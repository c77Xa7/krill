"""Change plans (T4.1): stored, unapplied file changes that the user reviews, then approves.

Every bulk change (batch edits, organiser, cover art, MusicBrainz, health fixes, MusicBee import,
AI proposals) is built as a plan. Nothing here writes files: approving enqueues an `apply_plan`
job, and the job writes each included item through library/writer.py, which logs it for undo.
Before an item is applied its file is revalidated against the plan's snapshot (size, modified
time, audio hash, and the old values); a file that changed since is skipped as stale.
"""

import asyncio
import contextlib
import io
import logging
import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from PIL import Image, UnidentifiedImageError
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.assistant.guard import refuse_if_assistant
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library import folders, grouping, personal, winpath, writer
from app.library.models import ChangePlan, ChangePlanItem, LibraryRoot, PlanImage, Track
from app.models import Job
from app.transcode.convert import ConvertError
from app.transcode.convert import Target as ConvertTarget

log = logging.getLogger("krill.plans")

KINDS = {"tags", "move", "art", "folder_image", "personal", "convert", "trash"}
MAX_ITEMS = 20_000
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_SIDE = 5000
IMAGE_MIMES = {"JPEG": "image/jpeg", "PNG": "image/png"}


class PlanError(Exception):
    """A plan request that cannot be done; the message is shown to the user."""


@dataclass
class NewItem:
    track: Track
    kind: str
    changes: dict[str, dict[str, Any]]  # field -> {"old": values | None, "new": values | None}
    image_id: int | None = None
    sidecars: list[list[str]] = field(default_factory=list)
    note: str | None = None


def check_image(data: bytes) -> tuple[str, int, int]:
    """(mime, width, height) of an upload, or PlanError: JPEG or PNG, size limits."""
    if not data:
        raise PlanError("The image is empty.")
    if len(data) > MAX_IMAGE_BYTES:
        raise PlanError("Images can be at most 10 MB.")
    try:
        with Image.open(io.BytesIO(data)) as im:
            fmt, (w, h) = im.format, im.size
            im.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as e:
        raise PlanError("That file is not a readable image.") from e
    if fmt not in IMAGE_MIMES:
        raise PlanError("Use a JPEG or PNG image.")
    if max(w, h) > MAX_IMAGE_SIDE or min(w, h) < 1:
        raise PlanError(f"Images can be at most {MAX_IMAGE_SIDE} pixels on a side.")
    return IMAGE_MIMES[fmt], w, h  # type: ignore[index]


async def new_plan(
    db: AsyncSession, user_id: int, source: str, title: str, options: dict[str, Any] | None = None
) -> ChangePlan:
    plan = ChangePlan(user_id=user_id, source=source, title=title[:300], options=options or {})
    db.add(plan)
    await db.flush()
    return plan


async def add_image(db: AsyncSession, plan: ChangePlan, data: bytes) -> PlanImage:
    mime, w, h = check_image(data)
    img = PlanImage(plan_id=plan.id, mime=mime, width=w, height=h, data=data)
    db.add(img)
    await db.flush()
    return img


async def add_items(db: AsyncSession, plan: ChangePlan, items: list[NewItem]) -> int:
    """Store items with a snapshot of each file. Returns how many there are in the plan now."""
    start = await db.scalar(
        select(func.count()).select_from(ChangePlanItem).where(ChangePlanItem.plan_id == plan.id)
    )
    if (start or 0) + len(items) > MAX_ITEMS:
        raise PlanError(f"A plan can change at most {MAX_ITEMS:,} items. Narrow the selection.")
    for i, it in enumerate(items, start=start or 0):
        assert it.kind in KINDS
        db.add(
            ChangePlanItem(
                plan_id=plan.id,
                track_id=it.track.id,
                position=i,
                kind=it.kind,
                changes=it.changes,
                image_id=it.image_id,
                sidecars=it.sidecars,
                note=it.note,
                base_size=it.track.file_size,
                base_mtime=it.track.mtime,
                base_hash=it.track.audio_hash,
            )
        )
    await db.flush()
    return (start or 0) + len(items)


async def get_plan(
    db: AsyncSession, user_id: int, plan_id: int, *, lock: bool = False
) -> ChangePlan:
    plan = await db.get(ChangePlan, plan_id, with_for_update=lock)
    if plan is None or plan.user_id != user_id:
        raise LookupError("No such plan")
    return plan


def _draft(plan: ChangePlan) -> None:
    if plan.status != "draft":
        raise PlanError("This plan was already approved or rejected, so it cannot change.")


async def counts(db: AsyncSession, plan_id: int) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(ChangePlanItem.kind, ChangePlanItem.status, ChangePlanItem.include, func.count())
            .where(ChangePlanItem.plan_id == plan_id)
            .group_by(ChangePlanItem.kind, ChangePlanItem.status, ChangePlanItem.include)
        )
    ).all()
    out: dict[str, Any] = {"total": 0, "included": 0, "by_kind": {}, "by_status": {}}
    for kind, st, inc, n in rows:
        out["total"] += n
        out["included"] += n if inc else 0
        out["by_kind"][kind] = out["by_kind"].get(kind, 0) + n
        out["by_status"][st] = out["by_status"].get(st, 0) + n
    out["tracks"] = (
        await db.scalar(
            select(func.count(func.distinct(ChangePlanItem.track_id))).where(
                ChangePlanItem.plan_id == plan_id
            )
        )
        or 0
    )
    return out


async def set_include(
    db: AsyncSession, plan: ChangePlan, include: bool, item_ids: list[int] | None
) -> None:
    _draft(plan)
    stmt = update(ChangePlanItem).where(ChangePlanItem.plan_id == plan.id)
    if item_ids is not None:
        stmt = stmt.where(ChangePlanItem.id.in_(item_ids))
    await db.execute(stmt.values(include=include))


async def edit_item(
    db: AsyncSession,
    plan: ChangePlan,
    item_id: int,
    *,
    include: bool | None,
    new: dict[str, list[str] | None] | None,
) -> ChangePlanItem:
    """Include/exclude one item or change its new values (tags, a move's path, personal)."""
    _draft(plan)
    item = await db.get(ChangePlanItem, item_id)
    if item is None or item.plan_id != plan.id:
        raise LookupError("No such item")
    if include is not None:
        item.include = include
    if new is not None:
        if item.kind in {"art", "folder_image"}:
            raise PlanError("Cover changes cannot be edited; exclude the item instead.")
        if item.kind in {"convert", "trash"}:
            raise PlanError("Conversions and deletions cannot be edited; exclude the item instead.")
        unknown = set(new) - set(item.changes)
        if unknown:
            raise PlanError(f"This item does not change {', '.join(sorted(unknown))}.")
        if item.kind == "tags":
            from app.library.tags_api import validate_changes

            try:
                new = validate_changes(new)
            except ValueError as e:
                raise PlanError(str(e)) from e
            # Show the value as the file will read back ("3/12" in MP3s), keeping the plan's
            # other planned numbers.
            track = await db.get(Track, item.track_id)
            assert track is not None
            planned = {f: c["new"] or [] for f, c in item.changes.items()}
            new = writer.fold_pairs(
                PurePosixPath(track.relative_path).suffix, {**track.tags, **planned}, new
            )
        if item.kind == "move":
            rel = (new.get("path") or [""])[0].strip()
            try:
                rel = folders.normalise_rel(rel)
            except folders.UnsafePath as e:
                raise PlanError("The path must stay inside the library folder.") from e
            problem = winpath.problem(rel) if rel else "empty"
            if problem:
                raise PlanError(f"That path is not valid on Windows ({problem}).")
            new = {"path": [rel]}
        item.changes = {
            f: {"old": c["old"], "new": new.get(f, c["new"])} for f, c in item.changes.items()
        }
    await db.flush()
    return item


async def approve(db: AsyncSession, plan: ChangePlan, user_id: int) -> Job:
    """The user's approval: queue the job that applies every included item. Only this function
    starts a plan, and only the plan's owner reaches it through the API (CLAUDE.md rule 11)."""
    refuse_if_assistant()
    _draft(plan)
    if plan.user_id != user_id:
        raise PlanError("Only the plan's owner can approve it.")
    if await writer.is_read_only(db):
        raise PlanError(
            "Krill is in read-only mode, so it does not change files. "
            "Turn read-only mode off in Settings first."
        )
    included = await db.scalar(
        select(func.count())
        .select_from(ChangePlanItem)
        .where(ChangePlanItem.plan_id == plan.id, ChangePlanItem.include.is_(True))
    )
    if not included:
        raise PlanError("No items are included, so there is nothing to apply.")
    job = await queue.enqueue(
        db, "apply_plan", {"plan_id": plan.id}, user_id=user_id, max_attempts=1
    )
    plan.status, plan.job_id = "applying", job.id
    await db.execute(
        update(ChangePlanItem)
        .where(ChangePlanItem.plan_id == plan.id, ChangePlanItem.include.is_(False))
        .values(status="skipped")
    )
    return job


async def close_cancelled(db: AsyncSession, plan_id: int, tally: dict[str, int]) -> None:
    """A plan whose job the user stopped, or that broke off: what was applied stays, and can be
    undone."""
    await db.execute(
        update(ChangePlan)
        .where(ChangePlan.id == plan_id, ChangePlan.status == "applying")
        .values(status="partial" if tally.get("applied") else "failed", result=dict(tally))
    )
    await db.commit()


async def reject(db: AsyncSession, plan: ChangePlan) -> None:
    _draft(plan)
    plan.status = "rejected"


# --- applying ----------------------------------------------------------------------------


def _stale_reason(item: ChangePlanItem, track: Track | None) -> str | None:
    if track is None or track.status != "present":
        return "The file is no longer in the library."
    if (track.file_size, track.mtime) != (item.base_size, item.base_mtime):
        return "The file changed since the plan was made."
    if item.base_hash and track.audio_hash and item.base_hash != track.audio_hash:
        return "The audio changed since the plan was made."
    return None


# Item kinds whose writes leave regrouping to the end of the plan (writer's `regroup=False`).
REGROUP_KINDS = {"tags", "move", "art"}
REGROUP_CHUNK = 500


def _old(item: ChangePlanItem, f: str) -> Any:
    return item.changes[f]["old"]


def _new(item: ChangePlanItem, f: str) -> Any:
    return item.changes[f]["new"]


async def _apply_item(
    db: AsyncSession,
    item: ChangePlanItem,
    track: Track,
    ctx: JobContext,
    source: str,
    options: dict[str, Any],
) -> int | None:
    """Write one item through the safe writer. Returns its change set id."""
    kw: dict[str, Any] = {"source": source, "user_id": ctx.user_id, "job_id": ctx.job_id}
    if item.kind == "convert":
        try:
            # A never-up item carries its own, lower quality (app/library/convert.py).
            quality = item.changes["convert"].get("quality") or options.get("quality")
            target = ConvertTarget.of(str(options.get("format")), quality)
        except ConvertError as e:
            raise writer.WriteError(str(e)) from e
        _new_track, result = await writer.convert_track(
            db, track, target, _new(item, "convert")[0], **kw
        )
        return result.change_set.id
    if item.kind == "trash":
        permanent = bool(options.get("permanent"))
        return (await writer.trash_track(db, track, permanent=permanent, **kw)).change_set.id
    if item.kind == "tags":
        result = await writer.write_tags(
            db,
            track,
            {f: _new(item, f) for f in item.changes},
            expect={f: _old(item, f) for f in item.changes},
            regroup=False,
            **kw,
        )
        return result.change_set.id
    if item.kind == "move":
        result = await writer.move_track(
            db,
            track,
            _new(item, "path")[0],
            sidecars=item.sidecars,
            expect_rel=_old(item, "path")[0],
            regroup=False,
            **kw,
        )
        return result.change_set.id
    image = await db.get(PlanImage, item.image_id) if item.image_id else None
    if item.kind == "art":
        if _new(item, "art") and image is None:
            raise writer.WriteError("The plan's image is gone.")
        result = await writer.write_art(
            db,
            track,
            image.data if image else None,
            image.mime if image else "image/jpeg",
            expect=(_old(item, "art") or [None])[0],
            regroup=False,
            **kw,
        )
        return result.change_set.id
    if item.kind == "folder_image":
        name = next(iter(item.changes))
        cs = await writer.save_folder_image(
            db,
            track,
            name,
            image.data if image else None,
            expect=(_old(item, name) or [None])[0],
            **kw,
        )
        return cs.id
    if item.kind == "personal":
        owner = ctx.user_id or await personal.owner_id(db)
        if owner is None:
            raise writer.WriteError("No user owns these values.")
        values = {f: personal.from_strings(f, _new(item, f)) for f in item.changes}
        m = await personal.modes_for(db, owner)
        in_file = {f: v for f, v in values.items() if m[f] != "database"}
        in_db = {f: v for f, v in values.items() if m[f] == "database"}
        cs_id = None
        if in_file:
            cs_id = (
                await personal.write_to_file(
                    db, track, owner, in_file, source=source, job_id=ctx.job_id
                )
            ).id
        if in_db:
            cs = await personal.set_in_database(
                db, track.id, owner, in_db, source=source, job_id=ctx.job_id
            )
            cs_id = cs_id or (cs.id if cs else None)
        return cs_id
    raise writer.WriteError(f"Unknown change kind {item.kind}.")


# Never treated as leftovers, even in formats the library does not scan.
AUDIO_LIKE = {
    ".aac", ".aif", ".aiff", ".alac", ".ape", ".dff", ".dsf", ".flac", ".m4a", ".m4b", ".mka",
    ".mp2", ".mp3", ".mp4", ".mpc", ".oga", ".ogg", ".opus", ".tta", ".wav", ".wma", ".wv",
}  # fmt: skip
LEFTOVER_MAX_FILES = 200
LEFTOVER_MAX_BYTES = 200 * 1024 * 1024


def _leftovers(folder: Path, audio: set[str]) -> list[Path] | None:
    """The folder's children when nothing under it is audio and it is small, else None."""
    total, count = 0, 0

    def unreadable(e: OSError) -> None:
        raise e  # it might hold music

    for dirpath, _dirs, names in os.walk(folder, onerror=unreadable):
        for name in names:
            if Path(name).suffix.lower() in audio:
                return None
            count += 1
            total += (Path(dirpath) / name).stat().st_size
            if count > LEFTOVER_MAX_FILES or total > LEFTOVER_MAX_BYTES:
                return None
    return list(folder.iterdir())


async def _cleanup_empty(
    db: AsyncSession,
    folders_by_root: dict[int, set[str]],
    *,
    leftovers_to: Path | None = None,
) -> tuple[int, list[str]]:
    """Remove folders the moves left empty, up to the library folder. With `leftovers_to`, a
    folder the moves came from that holds no audio (only images, .nfo, .cue, .log and the like)
    is emptied into that trash folder first. Returns (folders removed, trashed paths)."""
    removed, trashed = 0, []
    audio = AUDIO_LIKE | {
        f".{e}".lower() for e in await settings_service.get(db, "library.audio_extensions")
    }
    for root_id, rels in folders_by_root.items():
        root = await db.get(LibraryRoot, root_id)
        if root is None:
            continue
        base = folders.resolve_inside(folders.music_root(), root.rel_path)
        for rel in sorted(rels, key=lambda r: -r.count("/")):
            if leftovers_to is not None and rel:
                with contextlib.suppress(OSError, writer.WriteError, folders.UnsafePath):
                    path = folders.resolve_inside(base, rel)
                    children = await asyncio.to_thread(_leftovers, path, audio)
                    if children:
                        dest = leftovers_to / root.rel_path / rel
                        names = await asyncio.to_thread(writer.trash_leftovers, children, dest)
                        trashed += [f"{rel}/{n}" for n in names]
            while rel:
                try:
                    folders.resolve_inside(base, rel).rmdir()  # fails unless empty
                except OSError:
                    break
                removed += 1
                rel = rel.rpartition("/")[0]
    return removed, trashed


def redundant_folders(base: Path, audio: set[str]) -> list[tuple[str, int]]:
    """The top-most folders under `base` that hold no audio anywhere inside, with how many
    leftover files each holds (images, .nfo, .cue, .log and the like). A folder is kept when it
    holds a symlink, a hidden or system folder, something unreadable, or more leftovers than the
    post-organise cleanup would trash (LEFTOVER_MAX_FILES / LEFTOVER_MAX_BYTES)."""
    found: list[tuple[str, int]] = []

    def visit(path: Path, rel: str) -> tuple[bool, int, int]:  # (keep, files, bytes)
        keep, files, size = False, 0, 0
        candidates: list[tuple[str, int]] = []
        try:
            with os.scandir(path) as it:
                entries = list(it)
        except OSError:
            return True, 0, 0
        for entry in entries:
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
                if entry.is_symlink() or (is_dir and folders.is_hidden_or_system(entry)):
                    keep = True
                elif is_dir:
                    child = folders.child_rel(rel, entry.name)
                    k, f, s = visit(Path(entry.path), child)
                    if k:
                        keep = True
                    else:
                        candidates.append((child, f))
                        files, size = files + f, size + s
                elif Path(entry.name).suffix.lower() in audio:
                    keep = True
                else:
                    files, size = files + 1, size + entry.stat(follow_symlinks=False).st_size
            except OSError:
                keep = True
        if files > LEFTOVER_MAX_FILES or size > LEFTOVER_MAX_BYTES:
            keep = True
        if keep or not rel:  # this folder stays, so its redundant sub-folders are listed
            found.extend(candidates)
        return keep, files, size

    visit(base, "")
    return found


async def cleanup_folders_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: dry_run. Removes every folder in the library folders that holds no audio, the
    same rule as the cleanup after organising: leftover files go to Krill's trash folder (gone
    for good with "Bypass Krill's trash" on). A dry run only lists them."""
    dry_run = bool(ctx.payload.get("dry_run", True))
    sm = get_sessionmaker()
    async with sm() as db:
        if not dry_run and await writer.is_read_only(db):
            raise JobFailed("Krill is in read-only mode, so it does not change files.")
        permanent = bool(await settings_service.get(db, "library.bypass_trash"))
        audio = AUDIO_LIKE | {
            f".{e}".lower() for e in await settings_service.get(db, "library.audio_extensions")
        }
        roots = list((await db.execute(select(LibraryRoot).order_by(LibraryRoot.name))).scalars())
    trash = get_settings().data_dir / "trash" / f"cleanup-{ctx.job_id}"
    listed: list[dict[str, Any]] = []
    total, files, removed, trashed = 0, 0, 0, 0
    failed: list[str] = []
    for root in roots:
        await ctx.check_cancelled()
        try:
            base = folders.resolve_inside(folders.music_root(), root.rel_path)
        except folders.UnsafePath:
            continue
        if not base.is_dir():
            continue
        found = await asyncio.to_thread(redundant_folders, base, audio)
        for rel, count in found:
            total, files = total + 1, files + count
            if len(listed) < 500:
                listed.append({"root": root.name, "path": rel, "files": count})
            if dry_run:
                continue
            try:
                path = folders.resolve_inside(base, rel)
                children = await asyncio.to_thread(lambda p=path: list(p.iterdir()))
                if children:
                    dest = trash / root.rel_path / rel
                    await asyncio.to_thread(writer.trash_leftovers, children, dest)
                path.rmdir()
                removed, trashed = removed + 1, trashed + count
            except (OSError, writer.WriteError, folders.UnsafePath) as e:
                failed.append(f"{root.name}/{rel}: {e}")
        await ctx.progress({"folders": total})
    if dry_run:
        return {"total": total, "files": files, "folders": listed, "permanent": permanent}
    if permanent:
        await asyncio.to_thread(shutil.rmtree, trash, True)
    log.info("folder cleanup", extra={"removed": removed, "trashed": trashed, "failed": failed})
    return {"removed": removed, "trashed": trashed, "failed": failed, "folders": listed,
            "trash": None if permanent or not trashed else trash.name}  # fmt: skip


async def apply_plan_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: plan_id. Applies every included, pending item; one commit per item."""
    sm = get_sessionmaker()
    plan_id = ctx.payload["plan_id"]
    async with sm() as db:
        plan = await db.get(ChangePlan, plan_id)
        if plan is None:
            raise JobFailed("The plan no longer exists.")
        if plan.status != "applying":
            raise JobFailed("The plan is not approved.")
        source = plan.source if plan.source != "organiser" else "organise"
        options = dict(plan.options)
        ids = list(
            (
                await db.execute(
                    select(ChangePlanItem.id)
                    .where(
                        ChangePlanItem.plan_id == plan_id,
                        ChangePlanItem.include.is_(True),
                        ChangePlanItem.status == "pending",
                    )
                    .order_by(ChangePlanItem.position)
                )
            ).scalars()
        )
    tally = {"applied": 0, "stale": 0, "failed": 0, "skipped": 0}
    left_folders: dict[int, set[str]] = {}
    converted: set[int] = set()  # tracks whose "convert" item applied in this run
    # Albums and artists are regrouped once at the end (also when cancelled), not per write.
    regroup_ids: set[int] = set()
    try:
        for i, item_id in enumerate(ids):
            await ctx.check_cancelled()
            async with sm() as db:
                item = await db.get(ChangePlanItem, item_id)
                assert item is not None
                track = await db.get(Track, item.track_id)
                old_folder = track.folder if track else ""
                if reason := _stale_reason(item, track):
                    item.status, item.error = "stale", reason
                elif (
                    item.kind == "trash"
                    and options.get("after_convert")
                    and (item.track_id not in converted)
                ):
                    item.status = "skipped"
                    item.error = "The conversion did not finish, so the original was kept."
                else:
                    assert track is not None
                    try:
                        item.change_set_id = await _apply_item(
                            db, item, track, ctx, source, options
                        )
                        item.status, item.error = "applied", None
                    except writer.FileChanged as e:
                        await db.rollback()
                        item = await db.get(ChangePlanItem, item_id)
                        assert item is not None
                        item.status, item.error = "stale", str(e)
                    except (writer.WriteError, OSError) as e:
                        await db.rollback()
                        item = await db.get(ChangePlanItem, item_id)
                        assert item is not None
                        why = str(writer.as_write_error(e))
                        already = why.startswith(("The file already", "The folder already"))
                        item.status, item.error = ("skipped" if already else "failed"), why
                    else:
                        # Later items for the same file see Krill's own write, not an outside one.
                        # So do another plan's, such as an album edit's new cover next to its tags,
                        # for the kinds whose old values are checked again before they are written.
                        await db.execute(
                            update(ChangePlanItem)
                            .where(
                                ChangePlanItem.track_id == track.id,
                                ChangePlanItem.status == "pending",
                                ChangePlanItem.id != item.id,
                                or_(
                                    ChangePlanItem.plan_id == plan_id,
                                    and_(
                                        ChangePlanItem.kind.in_(("tags", "art", "folder_image")),
                                        ChangePlanItem.base_size == item.base_size,
                                        ChangePlanItem.base_mtime == item.base_mtime,
                                    ),
                                ),
                            )
                            .values(
                                base_size=track.file_size,
                                base_mtime=track.mtime,
                                base_hash=track.audio_hash,
                            )
                        )
                        if item.kind in {"move", "trash"} and old_folder:
                            left_folders.setdefault(track.library_root_id, set()).add(old_folder)
                        if item.kind == "convert":
                            converted.add(track.id)
                        if item.kind in REGROUP_KINDS:
                            regroup_ids.add(track.id)
                tally[item.status] += 1
                await db.commit()
            await ctx.progress({"done": i + 1, "total": len(ids), **tally})
    except Exception:  # stopped by the user, or by an error: never left "applying" for good
        async with sm() as db:
            await close_cancelled(db, plan_id, tally)
        raise
    finally:
        if regroup_ids:
            async with sm() as db:
                ordered = sorted(regroup_ids)
                for at in range(0, len(ordered), REGROUP_CHUNK):
                    await grouping.regroup(db, ordered[at : at + REGROUP_CHUNK])
                await db.commit()

    async with sm() as db:
        removed, trashed = 0, []
        if options.get("cleanup_empty") and left_folders:
            trash = None
            if options.get("cleanup_leftovers"):
                trash = get_settings().data_dir / "trash" / f"plan-{plan_id}"
            with contextlib.suppress(Exception):  # cleanup is best effort, never fatal
                removed, trashed = await _cleanup_empty(db, left_folders, leftovers_to=trash)
            if trash is not None and options.get("permanent"):  # trash bypassed: leftovers too
                await asyncio.to_thread(shutil.rmtree, trash, True)
        plan = await db.get(ChangePlan, plan_id)
        assert plan is not None
        ok = tally["applied"] + tally["skipped"]
        plan.status = (
            "applied" if ok == len(ids) else "failed" if tally["applied"] == 0 else "partial"
        )
        plan.result = {**tally, "folders_removed": removed}
        if trashed:
            plan.result["leftovers_trashed"] = trashed
        await db.commit()
    return {"plan_id": plan_id, **tally, "folders_removed": removed, "leftovers_trashed": trashed}
