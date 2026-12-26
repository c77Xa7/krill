"""File organiser (T4.4): move and rename files from a tag pattern, built as a change plan.

Pattern language (the file's own extension is always kept and added at the end):

    {albumartist}/{album}/[{disc}-][{track:02} - ]{title}

- `{token}` is a tag value; `{token:02}` pads numbers with zeros.
- `{a|b}` uses the first of a and b that has a value.
- `[ ... ]` is optional: it is left out when any token inside has no value.
- `/` separates folders. Tag values never create folders: a `/` inside a value is replaced.
- Missing values fall back: albumartist to artist, then both to "Unknown Artist", album to
  "Unknown Album", title to the file's current name. `{disc}` is empty for single-disc albums.

Names follow Windows rules (library/winpath.py); collisions, including names that differ only
in case, get " (2)", " (3)" ...; paths longer than the configured limit are shortened.
"""

import os
import re
from collections import defaultdict
from pathlib import Path, PurePosixPath
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobContext
from app.library import folders, personal, plans, winpath, writer
from app.library.models import Album, ChangePlan, LibraryRoot, Track

Values = list[str] | None

DEFAULT_PATTERN = "{albumartist}/{album}/[{disc}-][{track:02} - ]{title}"
TOKENS = {
    "albumartist",
    "artist",
    "album",
    "title",
    "year",
    "date",
    "disc",
    "disctotal",
    "track",
    "tracktotal",
    "genre",
    "composer",
    "ext",
    "filename",
}
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp"}
_TOKEN = re.compile(r"\{([a-z]+(?:\|[a-z]+)*)(?::(\d{1,2}))?\}")
_GROUP = re.compile(r"\[([^\[\]]*)\]")
MIN_SEGMENT = 8


class PatternError(ValueError):
    pass


def check_pattern(pattern: str) -> None:
    if not pattern.strip() or len(pattern) > 500:
        raise PatternError("Enter a pattern of up to 500 characters.")
    for m in _TOKEN.finditer(pattern):
        for name in m.group(1).split("|"):
            if name not in TOKENS:
                raise PatternError(f"Unknown token {{{name}}}.")
    rest = _TOKEN.sub("", pattern)
    if "{" in rest or "}" in rest:
        raise PatternError("A { or } is not part of a token.")
    if rest.count("[") != rest.count("]") or re.search(r"\[[^\]]*\[", rest):
        raise PatternError("Optional parts [ ] must be closed and cannot be nested.")
    if not _TOKEN.search(pattern.rsplit("/", 1)[-1]):
        raise PatternError("The file name part (after the last /) needs at least one token.")


def values_for(
    t: Track, multi_disc: bool, changed: dict[str, Values] | None = None
) -> dict[str, str]:
    """A track's pattern values; `changed` holds tag values a plan writes first (batch edits)."""
    first = lambda key: (t.tags.get(key) or [""])[0]  # noqa: E731
    out = {
        "albumartist": t.album_artist or "",
        "artist": t.artist or "",
        "album": t.album or "",
        "title": t.title or "",
        "year": str(t.year) if t.year else "",
        "date": t.date or "",
        "disc": str(t.disc_no) if t.disc_no and multi_disc else "",
        "disctotal": str(t.disc_total) if t.disc_total else "",
        "track": str(t.track_no) if t.track_no else "",
        "tracktotal": str(t.track_total) if t.track_total else "",
        "genre": (t.genres or [""])[0],
        "composer": first("composer"),
        "ext": PurePosixPath(t.relative_path).suffix.lstrip(".").lower(),
        "filename": PurePosixPath(t.relative_path).stem,
    }
    if changed:
        out.update(_changed_values(changed, multi_disc))
    return out


def _changed_values(changed: dict[str, Values], multi_disc: bool) -> dict[str, str]:
    """Pattern values from new tag values, read as the scanner reads them."""
    one = lambda key: (changed.get(key) or [""])[0]  # noqa: E731
    out = {
        k: one(k) for k in ("title", "album", "albumartist", "composer", "genre") if k in changed
    }
    if "artist" in changed:
        out["artist"] = "; ".join(changed["artist"] or [])
    if "date" in changed:
        d = one("date")
        out["date"] = d[:32]
        out["year"] = d[:4] if re.match(r"\d{4}", d) else ""
    for key, name in (("tracknumber", "track"), ("discnumber", "disc")):
        if key in changed:
            m = re.match(r"\s*(\d+)(?:\s*/\s*(\d+))?", one(key))
            n = str(int(m.group(1))) if m else ""
            out[name] = "" if name == "disc" and not multi_disc else n
            if m and m.group(2):
                out[f"{name}total"] = str(int(m.group(2)))
        if f"{name}total" in changed:
            m = re.match(r"\s*(\d+)", one(f"{name}total"))
            out[f"{name}total"] = str(int(m.group(1))) if m else ""
    return out


_FALLBACK = {
    "albumartist": "Unknown Artist",
    "artist": "Unknown Artist",
    "album": "Unknown Album",
}


def _token(m: re.Match[str], values: dict[str, str], *, fallback: bool) -> str:
    names = m.group(1).split("|")
    value = next((values[n] for n in names if values.get(n)), "")
    if not value and fallback and names[-1] == "albumartist":
        value = values["artist"]
    if not value and fallback:
        value = _FALLBACK.get(names[-1], values["filename"] if names[-1] == "title" else "")
    if value and m.group(2) and value.isdigit():
        value = value.zfill(int(m.group(2)))
    # A value is never a folder: clean it as one name, keeping inner spaces readable.
    return winpath.clean_component(value) if value else ""


def render(pattern: str, values: dict[str, str]) -> str:
    """The relative path (without extension) a pattern gives for one file's values."""

    def group(m: re.Match[str]) -> str:
        inner = m.group(1)
        parts = [_token(t, values, fallback=False) for t in _TOKEN.finditer(inner)]
        if not parts or not all(parts):
            return ""
        return _TOKEN.sub(lambda t: _token(t, values, fallback=False), inner)

    out = _GROUP.sub(group, pattern)
    out = _TOKEN.sub(lambda t: _token(t, values, fallback=True), out)
    segments = [winpath.clean_component(s) for s in out.split("/") if s.strip(" .")]
    return "/".join(segments) or winpath.clean_component(values["filename"])


def fit(rel_stem: str, suffix: str, max_len: int) -> tuple[str, bool]:
    """Shorten the longest segments until the path (with extension) fits. (path, shortened)."""
    segs = rel_stem.split("/")
    segs[-1] = segs[-1][: winpath.MAX_COMPONENT - len(suffix)]
    shortened = False
    while max_len and len("/".join(segs)) + len(suffix) > max_len:
        i = max(range(len(segs)), key=lambda j: len(segs[j]))
        over = len("/".join(segs)) + len(suffix) - max_len
        if len(segs[i]) <= MIN_SEGMENT:
            break
        segs[i] = segs[i][: max(MIN_SEGMENT, len(segs[i]) - over)].rstrip(" .") or "_"
        shortened = True
    return "/".join(segs) + suffix, shortened


def _unique(rel: str, taken: set[str]) -> str:
    stem, dot, ext = rel.rpartition(".")
    n = 2
    while rel.casefold() in taken:
        rel = f"{stem} ({n}){dot}{ext}"
        n += 1
    return rel


async def _root_base(db: AsyncSession, root_id: int) -> Path:
    root = await db.get(LibraryRoot, root_id)
    if root is None:
        raise plans.PlanError("A library folder was removed.")
    return folders.resolve_inside(folders.music_root(), root.rel_path)


async def targets(
    db: AsyncSession,
    tracks: list[Track],
    pattern: str,
    max_len: int,
    new_tags: dict[int, dict[str, Values]] | None = None,
) -> list[tuple[Track, str, list[str]]]:
    """(track, new relative path, notes) for every track, collisions resolved, in order.
    `new_tags` maps a track id to tag values written before the move (batch edits)."""
    check_pattern(pattern)
    album_ids = {t.album_id for t in tracks if t.album_id}
    discs = dict(
        (await db.execute(select(Album.id, Album.disc_count).where(Album.id.in_(album_ids)))).all()
    )
    moving = {t.id for t in tracks}
    # Every other file's current path is taken, so a plan never depends on its own order.
    taken: dict[int, set[str]] = defaultdict(set)
    for root_id, rel in (
        await db.execute(
            select(Track.library_root_id, func.lower(Track.relative_path)).where(
                Track.id.not_in(moving)
            )
        )
    ).all():
        taken[root_id].add(rel.casefold())
    bases: dict[int, Path] = {}
    dir_case: dict[tuple[int, str], str] = {}
    out: list[tuple[Track, str, list[str]]] = []
    for t in tracks:
        notes: list[str] = []
        base = bases.get(t.library_root_id) or bases.setdefault(
            t.library_root_id, await _root_base(db, t.library_root_id)
        )
        changed = (new_tags or {}).get(t.id)
        multi = (t.disc_total or 1) > 1 or discs.get(t.album_id or 0, 1) > 1
        if changed and "disctotal" in changed:
            multi = multi or int(_changed_values(changed, True).get("disctotal") or 0) > 1
        stem = render(pattern, values_for(t, multi, changed))
        suffix = PurePosixPath(t.relative_path).suffix
        rel, short = fit(stem, suffix, max_len)
        if short:
            notes.append("shortened to fit the path length limit")
        # Reuse the spelling of folders that exist on disk or earlier in this plan.
        rel = writer.existing_case(base, rel)
        parts = rel.split("/")
        for i in range(len(parts) - 1):
            key = (t.library_root_id, "/".join(parts[: i + 1]).casefold())
            parts[i] = dir_case.setdefault(key, parts[i])
        rel = "/".join(parts)
        own = t.relative_path.casefold()
        if rel.casefold() != own:
            fresh = _unique(rel, taken[t.library_root_id])
            while fresh.casefold() != own and (base / fresh).exists():
                taken[t.library_root_id].add(fresh.casefold())
                fresh = _unique(fresh, taken[t.library_root_id])
            if fresh != rel:
                notes.append("renamed to avoid a name collision")
            rel = fresh
        elif rel != t.relative_path:
            notes.append("case-only rename")
        taken[t.library_root_id].add(rel.casefold())
        out.append((t, rel, notes))
    return out


def _listing(path: Path) -> list[str]:
    try:
        return os.listdir(path)
    except OSError:
        return []


async def build_plan(
    db: AsyncSession,
    user_id: int,
    tracks: list[Track],
    pattern: str,
    *,
    cleanup_empty: bool,
    cleanup_leftovers: bool = False,
    title: str | None = None,
) -> ChangePlan:
    items = await move_items(db, tracks, pattern)
    if not items:
        raise plans.PlanError("Every file is already where the pattern puts it.")
    n = len(items)
    plan = await plans.new_plan(
        db,
        user_id,
        "organiser",
        title or f"Organise {n:,} file{'s' if n != 1 else ''}: {pattern}",
        {
            "pattern": pattern,
            "cleanup_empty": cleanup_empty or cleanup_leftovers,
            "cleanup_leftovers": cleanup_leftovers,
        },
    )
    await plans.add_items(db, plan, items)
    return plan


async def move_items(
    db: AsyncSession,
    tracks: list[Track],
    pattern: str,
    new_tags: dict[int, dict[str, Values]] | None = None,
) -> list[plans.NewItem]:
    """A "move" item, with its .lrc and image sidecars, for every track the pattern moves."""
    max_len = int(await settings_service.get(db, "organiser.max_path_length") or 0)
    exts = {f".{e}" for e in await settings_service.get(db, "library.audio_extensions")}
    moves = [(t, rel, n) for t, rel, n in await targets(db, tracks, pattern, max_len, new_tags)
             if rel != t.relative_path]  # fmt: skip
    items: list[plans.NewItem] = []
    by_folder: dict[tuple[int, str], list[int]] = defaultdict(list)
    for t, rel, notes in moves:
        base = await _root_base(db, t.library_root_id)
        sidecars: list[list[str]] = []
        old_stem = PurePosixPath(t.relative_path).stem
        new_stem = PurePosixPath(rel).with_suffix("").as_posix()
        for name in _listing(base / t.folder if t.folder else base):
            p = PurePosixPath(name)
            if p.suffix.lower() == ".lrc" and p.stem.casefold() == old_stem.casefold():
                old = f"{t.folder}/{name}" if t.folder else name
                sidecars.append([old, f"{new_stem}.lrc"])
        by_folder[(t.library_root_id, t.folder)].append(len(items))
        items.append(
            plans.NewItem(
                t,
                "move",
                {"path": {"old": [t.relative_path], "new": [rel]}},
                sidecars=sidecars,
                note="; ".join(notes) or None,
            )
        )
    # Images follow when every audio file of their folder moves to one new folder.
    for (root_id, folder), idx in by_folder.items():
        base = await _root_base(db, root_id)
        names = _listing(base / folder if folder else base)
        audio = [n for n in names if PurePosixPath(n).suffix.lower() in exts]
        moved_names = {PurePosixPath(items[i].track.relative_path).name for i in idx}
        dests = {PurePosixPath(items[i].changes["path"]["new"][0]).parent for i in idx}
        if len(audio) != len(moved_names) or len(dests) != 1:
            continue
        dest = dests.pop().as_posix()
        dest = "" if dest == "." else dest
        if dest == folder:
            continue
        last = items[idx[-1]]
        imgs = [n for n in names if PurePosixPath(n).suffix.lower() in IMAGE_SUFFIXES]
        for n in imgs:
            last.sidecars.append([f"{folder}/{n}" if folder else n, f"{dest}/{n}" if dest else n])
        if imgs:
            extra = f"also moves {', '.join(imgs)}"
            last.note = f"{last.note}; {extra}" if last.note else extra
    return items


async def preview(db: AsyncSession, tracks: list[Track], pattern: str) -> list[dict[str, Any]]:
    max_len = int(await settings_service.get(db, "organiser.max_path_length") or 0)
    return [
        {"track_id": t.id, "old": t.relative_path, "new": rel, "notes": notes}
        for t, rel, notes in await targets(db, tracks, pattern, max_len)
    ]


async def auto_organise_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: track_ids, the tracks a scan found new or whose pattern values changed outside
    Krill, and new_ids, the new ones among them. With `organiser.auto_on_new` on, they are
    organised at once by the organiser pattern: the plan is built and approved here, so its moves
    are logged and undoable like any other plan (PROJECT.md decision 106). Tracks without an album
    or an artist are left where they are, so nothing lands in "Unknown"; a missing title keeps the
    file's own name.

    With `organiser.auto_convert` on, new files in one of its `from` formats are converted
    instead: to where the pattern puts them (organise on and tagged) or next to themselves, with
    the originals going to Krill's trash folder, in a plan approved here the same way."""
    from app.library import convert
    from app.transcode.convert import ConvertError, Target

    async with get_sessionmaker()() as db:
        organise_on = bool(await settings_service.get(db, "organiser.auto_on_new"))
        convert_on = bool(await settings_service.get(db, "organiser.auto_convert"))
        if not organise_on and not convert_on:
            return {"plan_id": None, "reason": "Auto-organise is off."}
        if await writer.is_read_only(db):
            return {"plan_id": None, "reason": "Krill is in read-only mode."}
        owner = await personal.owner_id(db)
        if owner is None:
            return {"plan_id": None, "reason": "No user."}
        ids = [int(i) for i in ctx.payload.get("track_ids") or []]
        new_ids = {int(i) for i in ctx.payload.get("new_ids", ids)}
        wanted = (
            select(Track)
            .where(Track.id.in_(ids), Track.status == "present")
            .order_by(Track.relative_path)
        )
        tracks = list((await db.execute(wanted)).scalars())
        cleanup = bool(await settings_service.get(db, "organiser.auto_cleanup"))
        pattern = str(await settings_service.get(db, "organiser.pattern"))
        out: dict[str, Any] = {"plan_id": None}

        converting: list[Track] = []
        if convert_on:
            sources = {
                str(s) for s in await settings_service.get(db, "organiser.auto_convert_from")
            }
            try:
                target = Target.of(
                    str(await settings_service.get(db, "organiser.auto_convert_format")),
                    str(await settings_service.get(db, "organiser.auto_convert_quality")),
                )
            except ConvertError as e:
                out["convert_reason"] = str(e)
            else:
                never_up = bool(await settings_service.get(db, "organiser.auto_convert_never_up"))
                # A file the never-up rule leaves out is organised like any other.
                converting = [
                    t
                    for t in tracks
                    if t.id in new_ids
                    and (t.codec or "").lower() in sources
                    and not target.same_as(PurePosixPath(t.relative_path).suffix, t.codec)
                    and (not never_up or target.never_up(t.codec, t.bitrate) is not None)
                ]
                # By destination: organised into the pattern's place in the file's own library
                # folder, or (organise off, or untagged) next to the original.
                groups: dict[tuple[str, int | None], list[Track]] = defaultdict(list)
                for t in converting:
                    tagged = organise_on and t.album and (t.album_artist or t.artist)
                    groups[("folder", t.library_root_id) if tagged else ("source", None)].append(t)
                converted: list[dict[str, Any]] = []
                for (dest, root_id), group in groups.items():
                    try:
                        plan = await convert.build_plan(
                            db,
                            owner,
                            group,
                            target,
                            destination="folder" if dest == "folder" else "source",
                            root_id=root_id,
                            pattern=pattern if dest == "folder" else None,
                            delete_originals=True,
                            cleanup_leftovers=cleanup,
                            never_up=never_up,
                            title_prefix="Auto-convert: ",
                        )
                        job = await plans.approve(db, plan, owner)
                    except plans.PlanError as e:
                        await db.rollback()
                        await db.execute(wanted)  # the rollback expired the tracks: load them again
                        out["convert_reason"] = str(e)
                        continue
                    await db.commit()
                    converted.append({"plan_id": plan.id, "job_id": job.id, "tracks": len(group)})
                out["converted"] = converted

        if not organise_on:
            return out
        skip = {t.id for t in converting}
        ready = [t for t in tracks if t.id not in skip and t.album and (t.album_artist or t.artist)]
        untagged = len(tracks) - len(skip) - len(ready)
        out["untagged"] = untagged
        if not ready:
            return out
        n = len(ready)
        try:
            plan = await build_plan(
                db,
                owner,
                ready,
                pattern,
                cleanup_empty=cleanup,
                cleanup_leftovers=cleanup,
                title=f"Auto-organise {n:,} file{'s' if n != 1 else ''}",
            )
            job = await plans.approve(db, plan, owner)
        except plans.PlanError as e:
            await db.rollback()
            return out | {"reason": str(e)}
        await db.commit()
        return out | {"plan_id": plan.id, "job_id": job.id, "tracks": n}
