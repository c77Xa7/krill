"""Convert files to another format (MusicBee's "Convert"), built as a change plan.

Nothing is written here. Each file gets a "convert" item with the new file's path; with "delete
the originals", each also gets a "trash" item, which the apply job runs only if that file's
conversion succeeded. The converted file goes next to the original, or into a library folder the
user picks with an organiser pattern, never outside a library folder (CLAUDE.md rule 3).
"""

from collections import defaultdict
from pathlib import PurePosixPath
from typing import Any, Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import organise, plans, writer
from app.library.models import Album, ChangePlan, LibraryRoot, Track
from app.transcode.convert import Target


async def _taken(db: AsyncSession, root_ids: set[int]) -> dict[int, set[str]]:
    taken: dict[int, set[str]] = defaultdict(set)
    rows = await db.execute(
        select(Track.library_root_id, func.lower(Track.relative_path)).where(
            # A trashed or missing track's path is free: its file is gone.
            Track.library_root_id.in_(root_ids),
            Track.status == "present",
        )
    )
    for root_id, rel in rows.all():
        taken[root_id].add(rel.casefold())
    return taken


def _exists_note(paths: list[str]) -> str:
    """Left out because a file is already at the new path: named when there are only a few."""
    note = f"{len(paths):,} already converted"
    return note + (": " + ", ".join(paths) if len(paths) <= 3 else "")


async def build_plans(
    db: AsyncSession,
    user_id: int,
    tracks: list[Track],
    target: Target,
    *,
    destination: Literal["source", "folder"] = "source",
    root_id: int | None = None,
    pattern: str | None = None,
    delete_originals: bool = False,
    cleanup_leftovers: bool | None = None,
    never_up: bool = False,
    title_prefix: str = "",
    per_plan: int | None = None,
) -> list[ChangePlan]:
    """The conversion as one plan, or as plans of at most `per_plan` files each. With
    `never_up`, a lossy file below the target's bitrate is converted at its own bitrate
    (Target.never_up), and one that could only go up is left out."""
    if destination == "folder":
        if root_id is None or await db.get(LibraryRoot, root_id) is None:
            raise plans.PlanError("Choose a library folder for the converted files.")
        pattern = pattern or str(await settings_service.get(db, "organiser.pattern"))
        try:
            organise.check_pattern(pattern)
        except organise.PatternError as e:
            raise plans.PlanError(str(e)) from e
    max_len = int(await settings_service.get(db, "organiser.max_path_length") or 0)
    suffix = target.spec.suffix
    album_ids = {t.album_id for t in tracks if t.album_id}
    discs = dict(
        (await db.execute(select(Album.id, Album.disc_count).where(Album.id.in_(album_ids)))).all()
    )
    taken = await _taken(db, {t.library_root_id for t in tracks} | {root_id or 0})
    bases = {}
    items: list[plans.NewItem] = []
    same, up, exists = 0, 0, []
    for t in tracks:
        if target.same_as(PurePosixPath(t.relative_path).suffix, t.codec):
            same += 1
            continue
        own = target.never_up(t.codec, t.bitrate) if never_up else target
        if own is None:
            up += 1
            continue
        out_root = root_id if destination == "folder" and root_id else t.library_root_id
        if out_root not in bases:
            bases[out_root] = await organise._root_base(db, out_root)
        notes: list[str] = []
        if destination == "folder":
            assert pattern is not None
            multi = (t.disc_total or 1) > 1 or discs.get(t.album_id or 0, 1) > 1
            stem = organise.render(pattern, organise.values_for(t, multi))
            rel, short = organise.fit(stem, suffix, max_len)
            if short:
                notes.append("shortened to fit the path length limit")
        else:
            rel = PurePosixPath(t.relative_path).with_suffix(suffix).as_posix()
        rel = writer.existing_case(bases[out_root], rel)
        if rel.casefold() in taken[out_root] or (bases[out_root] / rel).exists():
            exists.append(rel)
            continue
        taken[out_root].add(rel.casefold())
        if out_root != t.library_root_id:
            notes.append("into another library folder")
        change: dict[str, object] = {"old": [t.relative_path], "new": [rel]}
        if own != target:
            # Applying converts this file at its own quality, not the plan's.
            change["quality"] = own.quality
            notes.insert(0, f"{own.label}, the file's own bitrate")
        items.append(
            plans.NewItem(t, "convert", {"convert": change}, note="; ".join(notes) or None)
        )
    left = []
    if same:
        left.append(f"{same:,} already {target.spec.label}")
    if up:
        left.append(f"{up:,} would only go up in bitrate")
    if exists:
        left.append(_exists_note(exists))
    if not items:
        raise plans.PlanError("Nothing to convert" + (f" ({'; '.join(left)})." if left else "."))
    size = per_plan or len(items)
    parts = [items[i : i + size] for i in range(0, len(items), size)]
    out: list[ChangePlan] = []
    for part_no, part in enumerate(parts, start=1):
        if delete_originals:
            part = part + [
                plans.NewItem(
                    it.track,
                    "trash",
                    {"trash": {"old": [it.track.relative_path], "new": None}},
                    note="moved to Krill's trash folder once its conversion succeeds",
                )
                for it in part
            ]
        n = sum(1 for it in part if it.kind == "convert")
        title = f"{title_prefix}Convert {n:,} file{'s' if n != 1 else ''} to {target.label}"
        if len(parts) > 1:
            title += f" (part {part_no} of {len(parts)})"
        if left and part_no == 1:
            title += f" (left out: {'; '.join(left)})"
        plan = await plans.new_plan(
            db,
            user_id,
            "convert",
            title,
            {
                "format": target.format,
                "quality": target.quality,
                "never_up": never_up,
                "left_out": same + up + len(exists),
                "destination": destination,
                "root_id": root_id,
                "pattern": pattern,
                "after_convert": delete_originals,
                # Folders the originals leave behind: removed when only leftovers remain.
                "cleanup_empty": delete_originals,
                "cleanup_leftovers": delete_originals
                if cleanup_leftovers is None
                else delete_originals and cleanup_leftovers,
            },
        )
        await plans.add_items(db, plan, part)
        out.append(plan)
    return out


async def build_plan(
    db: AsyncSession, user_id: int, tracks: list[Track], target: Target, **kw: Any
) -> ChangePlan:
    """One plan for `tracks` (see build_plans)."""
    return (await build_plans(db, user_id, tracks, target, **kw))[0]


async def build_library_plans(
    db: AsyncSession,
    user_id: int,
    target: Target,
    *,
    never_up: bool = True,
    delete_originals: bool = False,
) -> list[ChangePlan]:
    """Convert every present file in the library, each next to its original, in as many plans
    as the plan size limit needs (a converted file and its original's trash item stay in the
    same plan)."""
    tracks = list(
        (
            await db.execute(
                select(Track).where(Track.status == "present").order_by(Track.relative_path)
            )
        ).scalars()
    )
    if not tracks:
        raise plans.PlanError("The library has no files to convert.")
    return await build_plans(
        db,
        user_id,
        tracks,
        target,
        never_up=never_up,
        delete_originals=delete_originals,
        title_prefix="Convert library: ",
        per_plan=plans.MAX_ITEMS // (2 if delete_originals else 1),
    )
