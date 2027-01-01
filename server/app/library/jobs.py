"""Background jobs for the library: scan (T1.5) and audio hashing (T1.4).

Read only: nothing here writes to music files.

Scan: walk each root (stat only), read tags for new and changed files in batches, mark
vanished files `missing` (rows are never deleted, so history survives a moved drive).
Resumable: a file read during this run (scanned_at >= run start) is not read again after
a crash or a cancel, because a cancelled run is picked up by the next scan of that root.

Hash: hash the audio stream of tracks whose file changed since their last hash. A new
track whose hash matches a missing track is a move: the old row takes the new path and
keeps its ID, and the new row goes. So is a copy whose original vanished only later.
"""

import asyncio
import logging
import os
import threading
from dataclasses import asdict
from pathlib import Path
from typing import Any

from sqlalchemy import and_, delete, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app import settings_service
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobCancelled, JobContext
from app.library import folders, grouping, loudness, organise, personal, writer
from app.library.audio_hash import HashError, audio_hash
from app.library.models import (
    ChangePlanItem,
    ChangeSet,
    LibraryRoot,
    PersonalMetadata,
    PlayEvent,
    PlaylistEntry,
    ScanError,
    ScanRun,
    Track,
)
from app.library.reader import ReadError, TrackInfo, read_file
from app.models import Job

log = logging.getLogger(__name__)

BATCH = 200
HASH_BATCH = 20
HASH_CONCURRENCY = 2  # HDDs and SMB shares do not like many parallel readers


# Belong to the audio, not to a reading of the file: a scan or a move leaves them as they are.
_MEASURED = ("loudness", "loudness_peak", "loudness_hash")


class ScanAborted(Exception):
    """The root looks unavailable; nothing is marked missing."""


# --- walking --------------------------------------------------------------------------


class WalkStopped(Exception):
    pass


def walk(
    base: Path, extensions: set[str], stop: threading.Event | None = None
) -> tuple[dict[str, tuple[int, float]], list[str]]:
    """Return {relative path: (size, mtime)} of audio files, and folders that could not be read.

    Skips hidden and system entries and every symlink (a link could point outside the root).
    """
    files: dict[str, tuple[int, float]] = {}
    unreadable: list[str] = []
    stack = [""]
    while stack:
        if stop is not None and stop.is_set():
            raise WalkStopped
        rel = stack.pop()
        try:
            with os.scandir(base / rel if rel else base) as it:
                entries = list(it)
        except OSError:
            if rel == "":
                raise
            unreadable.append(rel)
            continue
        for entry in entries:
            if entry.is_symlink() or folders.is_hidden_or_system(entry):
                continue
            child = folders.child_rel(rel, entry.name)
            try:
                if entry.is_dir(follow_symlinks=False):
                    stack.append(child)
                elif entry.name.rsplit(".", 1)[-1].lower() in extensions and "." in entry.name:
                    st = entry.stat(follow_symlinks=False)
                    files[child] = (st.st_size, st.st_mtime)
            except OSError:
                unreadable.append(child)
    return files, unreadable


async def _walk_giving_way(
    ctx: JobContext, base: Path, extensions: set[str]
) -> tuple[dict[str, tuple[int, float]], list[str]]:
    """walk(), begun again after each file change that wanted to run: files may have moved."""
    while True:
        await ctx.give_way()
        stop = threading.Event()
        walking = asyncio.create_task(asyncio.to_thread(walk, base, extensions, stop))
        try:
            while not (await asyncio.wait({walking}, timeout=1))[0]:
                await ctx.check_cancelled()
                if await ctx.file_job_due():
                    stop.set()
            return await walking
        except WalkStopped:
            continue
        finally:
            stop.set()
            await asyncio.gather(walking, return_exceptions=True)


def _under(rel: str, prefixes: list[str]) -> bool:
    return any(rel == p or rel.startswith(p + "/") for p in prefixes)


def _still_there(base: Path, rels: list[str]) -> list[str]:
    return [rel for rel in rels if (base / rel).exists()]


def _read_batch(base: Path, rels: list[str]) -> list[tuple[str, TrackInfo | str]]:
    out: list[tuple[str, TrackInfo | str]] = []
    for rel in rels:
        try:
            out.append((rel, read_file(base / rel)))
        except ReadError as e:
            out.append((rel, str(e)))
    return out


# --- scan -----------------------------------------------------------------------------


async def _run_for(db: AsyncSession, ctx: JobContext, root: LibraryRoot, kind: str) -> ScanRun:
    """This job's run for the root (after a crash), else a cancelled run to resume, else new."""
    run = (
        await db.execute(
            select(ScanRun).where(ScanRun.job_id == ctx.job_id, ScanRun.library_root_id == root.id)
        )
    ).scalar_one_or_none()
    if run is not None and run.status == "done":
        return run  # this job finished the root before a restart
    if run is None:
        run = (
            await db.execute(
                select(ScanRun)
                .where(ScanRun.library_root_id == root.id)
                .order_by(ScanRun.id.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if run is None or run.status != "cancelled" or run.kind != kind:
            run = ScanRun(library_root_id=root.id, kind=kind, started_at=func.now())
            db.add(run)
    run.job_id = ctx.job_id
    run.status = "running"
    run.trigger = str(ctx.payload.get("trigger", "manual"))
    run.message = None
    run.finished_at = None
    await db.commit()
    await db.refresh(run)
    return run


async def _upsert(
    db: AsyncSession, root: LibraryRoot, rows: list[tuple[str, TrackInfo]], stats: dict[str, Any]
) -> list[int]:
    values = []
    for rel, info in rows:
        size, mtime = stats[rel]
        values.append(
            asdict(info)
            | {
                "library_root_id": root.id,
                "relative_path": rel,
                "folder": rel.rsplit("/", 1)[0] if "/" in rel else "",
                "file_size": size,
                "mtime": mtime,
                "status": "present",
                "missing_since": None,
                "scanned_at": func.now(),
            }
        )
    stmt = insert(Track).values(values)
    keep = {"id", "library_root_id", "relative_path", "created_at", "search", "audio_hash"}
    keep |= {"hash_mtime", "album_id", *_MEASURED}
    set_ = {c.name: stmt.excluded[c.name] for c in Track.__table__.columns if c.name not in keep}
    set_["updated_at"] = func.now()
    result = await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["library_root_id", "relative_path"], set_=set_
        ).returning(Track.id)
    )
    return list(result.scalars())


async def _store_batch(
    db: AsyncSession,
    root: LibraryRoot,
    run: ScanRun,
    good: list[tuple[str, TrackInfo]],
    stats: dict[str, Any],
) -> tuple[list[int], list[tuple[str, TrackInfo]]]:
    """Store a batch in one statement. If the database rejects it, store file by file, so one
    unusual file becomes a scan error instead of failing the whole scan."""
    try:
        async with db.begin_nested():
            return await _upsert(db, root, good, stats), good
    except DBAPIError:
        log.warning("batch insert failed, retrying file by file", exc_info=True)
    ids: list[int] = []
    stored: list[tuple[str, TrackInfo]] = []
    for rel, info in good:
        try:
            async with db.begin_nested():
                ids += await _upsert(db, root, [(rel, info)], stats)
            stored.append((rel, info))
        except DBAPIError as e:
            reason = str(getattr(e, "orig", e)).splitlines()[0][:300]
            db.add(
                ScanError(
                    scan_run_id=run.id,
                    library_root_id=root.id,
                    relative_path=rel,
                    error=f"Could not be stored: {reason}",
                )
            )
            run.error_count += 1
    return ids, stored


async def _scan_root(ctx: JobContext, db: AsyncSession, root: LibraryRoot, run: ScanRun) -> None:
    exts = {
        e.lower().lstrip(".") for e in await settings_service.get(db, "library.audio_extensions")
    }
    try:
        base = folders.resolve_inside(folders.music_root(), root.rel_path)
        if not base.is_dir():
            raise ScanAborted("The library folder is not available. Is the drive mounted?")
        files, unreadable = await _walk_giving_way(ctx, base, exts)
    except (OSError, folders.UnsafePath) as e:
        raise ScanAborted(f"The library folder cannot be read ({e}).") from e

    existing = {
        r.relative_path: r
        for r in (
            await db.execute(
                select(
                    Track.id,
                    Track.relative_path,
                    Track.file_size,
                    Track.mtime,
                    Track.status,
                    Track.scanned_at,
                ).where(Track.library_root_id == root.id)
            )
        ).all()
    }
    present = sum(1 for r in existing.values() if r.status == "present")
    if not files and present:
        raise ScanAborted(
            "The library folder looks empty but the index has tracks in it. "
            "Nothing was marked missing. Check that the drive is mounted."
        )

    for rel in unreadable:
        db.add(
            ScanError(
                scan_run_id=run.id,
                library_root_id=root.id,
                relative_path=rel,
                error="Folder could not be read",
            )
        )

    assert run.started_at is not None
    full = run.kind == "full"
    todo: list[str] = []
    for rel, (size, mtime) in files.items():
        old = existing.get(rel)
        if (
            old is None
            or old.status != "present"
            or old.file_size != size
            or old.mtime != mtime
            or (full and old.scanned_at < run.started_at)
        ):
            todo.append(rel)
    todo.sort()
    rewrite: list[int] = []
    added_ids: list[int] = []
    retagged: list[int] = []  # changed outside Krill in a way that can move them
    auto = (
        root.last_scan_at is not None  # a new library folder's first scan is not "new files"
        and (
            bool(await settings_service.get(db, "organiser.auto_on_new"))
            or bool(await settings_service.get(db, "organiser.auto_convert"))
        )
        and not await writer.is_read_only(db)
    )

    run.files_seen = len(files)
    await db.commit()
    total = len(todo)
    paused = False
    for start in range(0, total, BATCH):
        await ctx.check_cancelled()
        chunk = todo[start : start + BATCH]
        paused = await ctx.give_way() or paused
        if paused:  # a file change may have moved some of them: the next scan reads those
            chunk = await asyncio.to_thread(_still_there, base, chunk)
        old_ids = [r.id for c in chunk if (r := existing.get(c))]
        before = await _pattern_values(db, old_ids) if auto else {}
        results = await asyncio.to_thread(_read_batch, base, chunk)
        good = [(rel, info) for rel, info in results if isinstance(info, TrackInfo)]
        for rel, err in results:
            if isinstance(err, str):
                db.add(
                    ScanError(
                        scan_run_id=run.id, library_root_id=root.id, relative_path=rel, error=err
                    )
                )
                run.error_count += 1
        if good:
            ids, good = await _store_batch(db, root, run, good, files)
            await grouping.regroup(db, ids)
            # Personal metadata conflict rule (PROJECT.md 6.3): new or outside-changed files win.
            q = select(Track.id, Track.relative_path).where(Track.id.in_(ids))
            rels = {r.id: r.relative_path for r in (await db.execute(q)).all()}
            outside = {
                tid
                for tid, rel in rels.items()
                if (old := existing.get(rel)) is None or (old.file_size, old.mtime) != files[rel]
            }
            rewrite += await personal.reconcile(db, ids, outside)
            added_ids += [tid for tid, rel in rels.items() if rel not in existing]
        new = sum(1 for rel, _ in good if rel not in existing)
        run.added += new
        run.changed += len(good) - new
        await db.commit()
        if auto and before:
            after = await _pattern_values(db, list(before))
            retagged += [tid for tid, values in after.items() if values != before[tid]]
        await ctx.progress(
            {
                "root_id": root.id,
                "root": root.name,
                "done": min(start + BATCH, total),
                "total": total,
            }
        )

    gone = [
        r.id
        for rel, r in existing.items()
        if r.status == "present" and rel not in files and not _under(rel, unreadable)
    ]
    if paused:  # the list of files is from before the change: the next scan marks missing files
        gone = []
    if gone:
        albums: set[int | None] = set()
        for i in range(0, len(gone), 10_000):  # Postgres takes at most 32,767 values at once
            marked = await db.execute(
                update(Track)
                .where(Track.id.in_(gone[i : i + 10_000]))
                .values(status="missing", missing_since=func.now())
                .returning(Track.album_id)
            )
            albums.update(marked.scalars())
        await grouping.refresh_albums(db, {a for a in albums if a})
        await grouping.prune_orphans(db)
    run.removed += len(gone)
    if rewrite and not await writer.is_read_only(db):
        # Unchanged files whose database values are newer: write them back (rule for "both").
        await queue.enqueue(db, "personal_write", {"track_ids": rewrite}, max_attempts=1)
    if auto and (added_ids or retagged):
        await queue.enqueue(
            db,
            "auto_organise",
            {"track_ids": added_ids + retagged, "new_ids": added_ids},
            max_attempts=1,
        )
    run.unchanged = max(len(files) - len(todo), 0)
    run.error_count = await _count_errors(db, run.id)
    run.status = "done"
    run.finished_at = func.now()
    root.last_scan_at = func.now()
    await db.commit()


async def _pattern_values(db: AsyncSession, ids: list[int]) -> dict[int, dict[str, str]]:
    """Each track's organiser pattern values as the database holds them now."""
    if not ids:
        return {}
    q = select(Track).where(Track.id.in_(ids)).execution_options(populate_existing=True)
    return {t.id: organise.values_for(t, True) for t in (await db.execute(q)).scalars()}


async def _count_errors(db: AsyncSession, run_id: int) -> int:
    return (
        await db.execute(select(func.count()).where(ScanError.scan_run_id == run_id))
    ).scalar_one()


async def scan(ctx: JobContext) -> dict[str, Any]:
    kind = "full" if ctx.payload.get("full") else "incremental"
    root_id = ctx.payload.get("root_id")
    summary: list[dict[str, Any]] = []
    async with get_sessionmaker()() as db:
        q = select(LibraryRoot.id).order_by(LibraryRoot.id)
        if root_id is not None:
            q = q.where(LibraryRoot.id == int(root_id))
        root_ids = list((await db.execute(q)).scalars())
        for rid in root_ids:
            # Re-fetched each time: a rollback after a failed root expires loaded objects.
            root = await db.get(LibraryRoot, rid)
            if root is None:
                continue
            run = await _run_for(db, ctx, root, kind)
            run_id, status = run.id, run.status
            if status != "done":
                try:
                    await _scan_root(ctx, db, root, run)
                    status = "done"
                except JobCancelled:
                    await _finish(db, run_id, "cancelled", "Cancelled. The next scan resumes it.")
                    raise
                except ScanAborted as e:
                    status = await _finish(db, run_id, "failed", str(e))
                except Exception as e:
                    await _finish(db, run_id, "failed", f"{type(e).__name__}: {e}")
                    raise
            summary.append({"root_id": rid, "scan_run_id": run_id, "status": status})
        await enqueue_hash_if_idle(db)
        await db.commit()
    return {"runs": summary}


async def _finish(db: AsyncSession, run_id: int, status: str, message: str) -> str:
    await db.rollback()
    await db.execute(
        update(ScanRun)
        .where(ScanRun.id == run_id)
        .values(
            status=status,
            message=message,
            finished_at=func.now(),
            error_count=select(func.count())
            .where(ScanError.scan_run_id == run_id)
            .scalar_subquery(),
        )
    )
    await db.commit()
    return status


async def enqueue_hash_if_idle(db: AsyncSession) -> None:
    busy = (
        await db.execute(
            select(Job.id)
            .where(Job.type == "hash_tracks", Job.status.in_(("queued", "running")))
            .limit(1)
        )
    ).first()
    if busy is None:
        await queue.enqueue(db, "hash_tracks", priority=-1)


# --- hash and move detection ----------------------------------------------------------

# Columns that describe the file and its tags; a move copies these onto the old row.
_FILE_COLUMNS = [
    c.name
    for c in Track.__table__.columns
    if c.name not in {"id", "created_at", "search", "album_id", "updated_at", *_MEASURED}
]


# The same song in the same place on an album: a copy of the file, not the song on another album.
_SAME_SONG = ("title", "artist", "album", "album_artist", "track_no", "disc_no")


async def _merge_move(db: AsyncSession, new: Track, old: Track) -> None:
    data = {name: getattr(new, name) for name in _FILE_COLUMNS}
    # What Krill already did to the file under its new row (auto-organise) stays undoable.
    for table in (ChangeSet, ChangePlanItem):
        await db.execute(update(table).where(table.track_id == new.id).values(track_id=old.id))
    await db.execute(delete(Track).where(Track.id == new.id))
    await db.flush()
    await db.execute(update(Track).where(Track.id == old.id).values(**data, updated_at=func.now()))
    await grouping.regroup(db, [old.id])


async def _merge_copied(db: AsyncSession) -> int:
    """Files that were copied, scanned, and only then deleted from the old place: the copy has a
    row of its own by then. It takes over the old row when it has the same audio and tags, and
    nothing of its own that the old row lacks."""
    old, new = aliased(Track), aliased(Track)
    mine, theirs = aliased(PersonalMetadata), aliased(PersonalMetadata)
    knows_more = (
        select(mine.id)
        .outerjoin(theirs, and_(theirs.user_id == mine.user_id, theirs.track_id == old.id))
        .where(
            mine.track_id == new.id,
            or_(
                and_(mine.rating.is_not(None), mine.rating.is_distinct_from(theirs.rating)),
                and_(mine.loved, func.coalesce(theirs.loved, False).is_(False)),
                mine.play_count > func.coalesce(theirs.play_count, 0),
            ),
        )
    )
    pairs = await db.execute(
        select(old.id, new.id)
        .join(new, and_(new.audio_hash == old.audio_hash, new.id > old.id))
        .where(
            old.status == "missing",
            new.status == "present",
            new.hash_mtime == new.mtime,
            *(getattr(new, c).is_not_distinct_from(getattr(old, c)) for c in _SAME_SONG),
            ~exists().where(PlaylistEntry.track_id == new.id),
            ~exists().where(PlayEvent.track_id == new.id),
            ~knows_more.exists(),
        )
        .order_by(old.id, new.id)
    )
    used: set[int] = set()
    merged = 0
    for old_id, new_id in pairs.all():
        if old_id in used or new_id in used:
            continue
        used |= {old_id, new_id}
        gone, copy = await db.get(Track, old_id), await db.get(Track, new_id)
        if gone is not None and copy is not None:
            await _merge_move(db, copy, gone)
            merged += 1
    await db.commit()
    return merged


async def hash_tracks(ctx: JobContext) -> dict[str, Any]:
    hashed = moved = failed = 0
    sem = asyncio.Semaphore(HASH_CONCURRENCY)
    async with get_sessionmaker()() as db:
        roots = {r.id: r for r in (await db.execute(select(LibraryRoot))).scalars()}
        while True:
            await ctx.check_cancelled()
            await ctx.give_way()
            batch = list(
                (
                    await db.execute(
                        select(Track)
                        .where(
                            Track.status == "present",
                            Track.hash_mtime.is_distinct_from(Track.mtime),
                        )
                        .order_by(Track.id)
                        .limit(HASH_BATCH)
                    )
                ).scalars()
            )
            if not batch:
                break

            async def one(t: Track) -> str | None:
                root = roots.get(t.library_root_id)
                if root is None:
                    return None
                try:
                    base = folders.resolve_inside(folders.music_root(), root.rel_path)
                    async with sem:
                        return await audio_hash(folders.resolve_inside(base, t.relative_path))
                except (HashError, OSError, folders.UnsafePath) as e:
                    log.warning("hash failed for track %s: %s", t.id, e)
                    return None

            results = await asyncio.gather(*(one(t) for t in batch))
            for t, h in zip(batch, results, strict=True):
                first_hash = t.audio_hash is None
                t.audio_hash = h
                t.hash_mtime = t.mtime  # also on failure, so a bad file is not retried forever
                if h is None:
                    failed += 1
                    continue
                hashed += 1
                if not first_hash:
                    continue
                old = (
                    await db.execute(
                        select(Track)
                        .where(Track.status == "missing", Track.audio_hash == h)
                        .order_by(Track.id)
                        .limit(1)
                    )
                ).scalar_one_or_none()
                if old is not None:
                    await db.flush()
                    await _merge_move(db, t, old)
                    moved += 1
            await db.commit()
            db.expunge_all()
            await ctx.progress({"hashed": hashed, "moved": moved})
        moved += await _merge_copied(db)
        await loudness.enqueue_if_needed(db)
        await db.commit()
    return {"hashed": hashed, "moved": moved, "failed": failed}


async def request_scan(
    db: AsyncSession, *, root_id: int | None = None, full: bool = False, trigger: str = "manual"
) -> Job:
    """Queue a scan unless one is already queued or running; then that one is returned."""
    existing = (
        await db.execute(
            select(Job)
            .where(Job.type == "scan", Job.status.in_(("queued", "running")))
            .order_by(Job.id)
            .limit(1)
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing
    payload: dict[str, Any] = {"full": full, "trigger": trigger}
    if root_id is not None:
        payload["root_id"] = root_id
    return await queue.enqueue(db, "scan", payload, priority=1)
