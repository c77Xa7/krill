"""Tag edits and undo as jobs (T2.2, T2.3). Every file change goes through library/writer.py."""

import asyncio
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.assistant.guard import refuse_if_assistant
from app.db import get_sessionmaker
from app.jobs.context import JobContext, JobFailed
from app.library import personal, writer
from app.library.models import ChangePlan, ChangeSet, LibraryRoot, TagChange, Track


def _mime(data: bytes | None) -> str:
    return "image/png" if data and data[:4] == bytes([0x89, 0x50, 0x4E, 0x47]) else "image/jpeg"


async def undo_change_set(
    db: AsyncSession, change_set_id: int, *, user_id: int | None, job_id: int | None
) -> ChangeSet:
    """Write a change set's old values back through the safe writer. The caller commits."""
    refuse_if_assistant()
    cs = await db.get(ChangeSet, change_set_id, with_for_update=True)
    if cs is None:
        raise writer.WriteError("That change no longer exists.")
    if cs.undone_by_id is not None:
        raise writer.WriteError("That change was already undone.")
    track = await db.get(Track, cs.track_id)
    if track is None:
        raise writer.WriteError("The track is no longer in the library.")
    fields = list(
        (await db.execute(select(TagChange).where(TagChange.change_set_id == cs.id))).scalars()
    )
    if any(f.field == "delete" for f in fields):
        raise writer.WriteError(
            "This file was deleted for good (Krill's trash was bypassed), so it cannot be put back."
        )
    if cs.size_after is None:  # a database-only change of personal metadata
        undo = await personal.undo_database_change(db, cs, fields, job_id=job_id)
        cs.undone_by_id = undo.id
        return undo
    by_field = {f.field: f for f in fields}
    if "trash" in by_field or "convert" in by_field:  # undo a delete or conversion: trash it
        if trashed := by_field.get("trash"):
            result = await writer.restore_track(
                db,
                track,
                (trashed.new_value or [""])[0],
                source="undo",
                user_id=user_id,
                job_id=job_id,
            )
        else:
            result = await writer.trash_track(
                db, track, source="undo", user_id=user_id, job_id=job_id
            )
        cs.undone_by_id = result.change_set.id
        return result.change_set
    if "restore" in by_field:
        result = await writer.trash_track(db, track, source="undo", user_id=user_id, job_id=job_id)
        cs.undone_by_id = result.change_set.id
        return result.change_set
    if path := by_field.get("path"):
        side = by_field.get("sidecars")
        pairs = zip(side.old_value or [], side.new_value or [], strict=True) if side else []
        back = [[n, o] for o, n in pairs]
        result = await writer.move_track(
            db,
            track,
            (path.old_value or [""])[0],
            source="undo",
            sidecars=back,
            user_id=user_id,
            job_id=job_id,
            expect_rel=(path.new_value or [""])[0],
        )
        cs.undone_by_id = result.change_set.id
        return result.change_set
    if art := by_field.get("art"):
        result = await writer.write_art(
            db,
            track,
            art.old_art,
            _mime(art.old_art),
            source="undo",
            user_id=user_id,
            job_id=job_id,
            expect=(art.new_value or [None])[0],
        )
        cs.undone_by_id = result.change_set.id
        return result.change_set
    if img := by_field.get("folder_image"):
        name = (img.old_value or img.new_value or [""])[0]
        undo_cs = await writer.save_folder_image(
            db,
            track,
            name,
            img.old_art,
            source="undo",
            user_id=user_id,
            job_id=job_id,
            expect=(img.new_value or [None, None])[1],
        )
        cs.undone_by_id = undo_cs.id
        return undo_cs
    back = {f.field: f.old_value for f in fields}
    for n_key, t_key in (("tracknumber", "tracktotal"), ("discnumber", "disctotal")):
        # MP3 keeps both in one frame, where writing "3" over "3/12" would keep the total.
        f = by_field.get(n_key)
        gained = f and "/" in (f.new_value or [""])[0] and "/" not in (f.old_value or [""])[0]
        if gained and t_key not in back:
            back[t_key] = None
    stored = {f: personal.file_value(f, track.tags) for f in personal.FIELDS}
    result = await writer.write_tags(
        db,
        track,
        back,
        source="undo",
        user_id=user_id,
        job_id=job_id,
        expect={f.field: f.new_value for f in fields},
    )
    cs.undone_by_id = result.change_set.id
    owner = await personal.owner_id(db)
    if owner is not None:
        # Only what this undo changed: a newer rating may still wait to be written to the file.
        changed = [f for f, v in stored.items() if v != personal.file_value(f, track.tags)]
        await personal.sync_from_file(db, track, owner, changed)
    return result.change_set


async def _restore_leftovers(db: AsyncSession, job_id: int | None) -> int:
    """Once nothing a plan's job did is left to undo, put back the leftover files (covers, logs)
    its folder clean-up moved to the trash."""
    if job_id is None:
        return 0
    left = await db.scalar(
        select(ChangeSet.id)
        .where(ChangeSet.job_id == job_id, ChangeSet.undone_by_id.is_(None))
        .limit(1)
    )
    plan_id = await db.scalar(select(ChangePlan.id).where(ChangePlan.job_id == job_id))
    if left is not None or plan_id is None:
        return 0
    roots = list((await db.execute(select(LibraryRoot.rel_path))).scalars())
    return await asyncio.to_thread(writer.restore_leftovers, f"plan-{plan_id}", roots)


async def write_tags_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: track_id, changes ({field: [values] | null})."""
    async with get_sessionmaker()() as db:
        track = await db.get(Track, ctx.payload["track_id"])
        if track is None:
            raise JobFailed("The track is no longer in the library.")
        try:
            result = await writer.write_tags(
                db,
                track,
                ctx.payload["changes"],
                source=ctx.payload.get("source", "user"),
                user_id=ctx.user_id,
                job_id=ctx.job_id,
            )
        except writer.WriteError as e:
            raise JobFailed(str(e)) from e
        await db.commit()
        return {
            "track_id": track.id,
            "change_set_id": result.change_set.id,
            "changed": sorted(result.changed),
        }


async def undo_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: change_set_id (undo one change) or job_id (undo every change a job made)."""
    sm = get_sessionmaker()
    if "change_set_id" in ctx.payload:
        async with sm() as db:
            try:
                cs = await undo_change_set(
                    db, ctx.payload["change_set_id"], user_id=ctx.user_id, job_id=ctx.job_id
                )
            except (writer.WriteError, OSError) as e:
                raise JobFailed(str(writer.as_write_error(e))) from e
            await db.commit()
            undone = await db.get(ChangeSet, ctx.payload["change_set_id"])
            await _restore_leftovers(db, undone.job_id if undone else None)
            return {"undone": 1, "change_set_id": cs.id, "failed": []}

    async with sm() as db:
        ids = list(
            (
                await db.execute(
                    select(ChangeSet.id)
                    .where(
                        ChangeSet.job_id == ctx.payload["job_id"],
                        ChangeSet.undone_by_id.is_(None),
                    )
                    .order_by(ChangeSet.id.desc())  # newest first, so later edits unwind first
                )
            ).scalars()
        )
    if not ids:
        raise JobFailed("That job has no changes left to undo.")
    failed: list[dict[str, Any]] = []
    for i, cs_id in enumerate(ids):
        await ctx.check_cancelled()
        async with sm() as db:
            try:
                await undo_change_set(db, cs_id, user_id=ctx.user_id, job_id=ctx.job_id)
                await db.commit()
            except (writer.WriteError, OSError) as e:
                await db.rollback()
                error = str(writer.as_write_error(e))
                failed.append({"change_set_id": cs_id, "error": error})
        await ctx.progress({"done": i + 1, "total": len(ids)})
    async with sm() as db:
        await _restore_leftovers(db, ctx.payload["job_id"])
    return {"undone": len(ids) - len(failed), "failed": failed}
