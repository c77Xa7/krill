"""Fixes from the review of 2026-12-24 (docs/code-review-2026-12-24.md) for what could lose a file,
its history or an undo. Each test failed before its fix."""

import asyncio
import errno
import os
import shutil
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobFailed
from app.library import edits, jobs, personal, plans, writer
from app.library.models import ChangePlan, ChangeSet, PersonalMetadata, TagChange, Track
from app.library.reader import read_file
from app.models import Job
from tests.conftest import alembic_config, pick
from tests.test_personal import fresh, run_queued
from tests.test_plans import apply, jpeg, make_plan, title_item
from tests.test_undo import run


def drive_error(*_: Any, **__: Any) -> Any:
    raise OSError(errno.EIO, "The network drive went away")


@pytest.mark.parametrize("name", ["Convert", "path", "trash", "ART"])
async def test_tags_named_like_history_entries_are_refused(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], name: str
) -> None:
    """Undoing an edit of a tag called CONVERT would have trashed the song."""
    t = pick(scanned, "flac")
    with pytest.raises(JobFailed, match="cannot edit a tag called"):
        await run(db, "write_tags", {"track_id": t.id, "changes": {name: ["x"]}})


async def test_history_is_kept_when_the_job_breaks_right_after_a_write(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    t = pick(scanned, "mp3")
    tid, path, old = t.id, music / t.relative_path, t.title
    await writer.write_tags(db, t, {"title": ["Changed"]}, source="user")
    await db.rollback()  # as after a crash or a database error
    assert read_file(path).title == "Changed"
    row = (await db.execute(select(TagChange).where(TagChange.field == "title"))).scalar_one()
    assert row.old_value == [old]
    cs = await db.get(ChangeSet, row.change_set_id)
    assert cs is not None and cs.track_id == tid
    assert (cs.size_after, cs.mtime_after) == (path.stat().st_size, path.stat().st_mtime)


async def test_no_history_for_a_write_that_did_not_happen(
    db: AsyncSession, music: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    t = pick(scanned, "mp3")
    path = music / t.relative_path
    before = path.read_bytes()
    monkeypatch.setattr(writer.os, "replace", drive_error)
    with pytest.raises(writer.WriteError, match="network drive went away"):
        await writer.write_tags(db, t, {"title": ["Changed"]}, source="user")
    await db.rollback()
    assert path.read_bytes() == before
    assert await db.scalar(select(func.count()).select_from(ChangeSet)) == 0
    assert not list(path.parent.glob(".krill-*"))


async def test_a_copy_that_breaks_off_leaves_nothing_under_the_real_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A restore from the trash (another drive) that is cut short must not look like the song."""
    src, dest = tmp_path / "trash" / "a.flac", tmp_path / "music" / "a.flac"
    src.parent.mkdir()
    src.write_bytes(b"x" * 1000)
    rename = os.rename

    def across_drives(a: Any, b: Any) -> None:
        if Path(a).parent != Path(b).parent:
            raise OSError(errno.EXDEV, "Cross-device link")
        rename(a, b)

    seen: list[bool] = []

    def half_a_copy(_a: Any, b: Any) -> None:
        Path(b).write_bytes(b"x" * 500)
        seen.append(dest.exists())
        drive_error()

    monkeypatch.setattr(writer.os, "rename", across_drives)
    copy2 = shutil.copy2
    monkeypatch.setattr(writer.shutil, "copy2", half_a_copy)
    with pytest.raises(OSError, match="network drive"):
        writer._move_file(src, dest)
    assert seen == [False]
    assert src.is_file() and not list(dest.parent.iterdir())

    monkeypatch.setattr(writer.shutil, "copy2", copy2)
    writer._move_file(src, dest)
    assert dest.read_bytes() == b"x" * 1000 and not src.exists()
    assert [p.name for p in dest.parent.iterdir()] == ["a.flac"]


async def test_a_case_only_rename_that_fails_puts_the_name_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    src = tmp_path / "song.mp3"
    src.write_bytes(b"x")
    rename = os.rename

    def refuse_new_name(a: Any, b: Any) -> None:
        if Path(b).name == "SONG.mp3":
            drive_error()
        rename(a, b)

    monkeypatch.setattr(writer.os, "rename", refuse_new_name)
    with pytest.raises(OSError, match="network drive"):
        writer._rename(src, tmp_path / "SONG.mp3")
    assert os.listdir(tmp_path) == ["song.mp3"]


async def test_history_follows_a_file_recognised_as_moved(
    db: AsyncSession, scanned: dict[str, Track]
) -> None:
    old, new = pick(scanned, "mp3"), pick(scanned, "flac")
    old_id = old.id
    cs = (await writer.write_tags(db, new, {"title": ["Moved"]}, source="user")).change_set.id
    await db.commit()
    await jobs._merge_move(db, new, old)
    await db.commit()
    db.expire_all()
    kept = await db.get(ChangeSet, cs)
    assert kept is not None and kept.track_id == old_id


async def test_undo_removes_a_total_added_to_an_mp3(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    t = pick(scanned, "mp3")
    tid, path = t.id, music / t.relative_path
    await run(
        db, "write_tags", {"track_id": tid, "changes": {"tracknumber": ["3"], "tracktotal": None}}
    )
    before = read_file(path)
    assert (before.track_no, before.track_total) == (3, None)
    done = await run(db, "write_tags", {"track_id": tid, "changes": {"tracktotal": ["12"]}})
    assert read_file(path).track_total == 12
    await run(db, "undo", {"change_set_id": done["change_set_id"]})
    after = read_file(path)
    assert (after.track_no, after.track_total) == (before.track_no, None)
    assert after.tags == before.tags


async def test_undo_puts_back_a_track_number_that_is_no_number(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    t = pick(scanned, "flac")
    tid, path = t.id, music / t.relative_path
    await run(db, "write_tags", {"track_id": tid, "changes": {"tracknumber": ["A1"]}})
    assert read_file(path).tags["tracknumber"] == ["A1"]
    second = await run(db, "write_tags", {"track_id": tid, "changes": {"tracknumber": ["1"]}})
    await run(db, "undo", {"change_set_id": second["change_set_id"]})
    assert read_file(path).tags["tracknumber"] == ["A1"]


async def test_undo_of_a_tag_edit_keeps_newer_play_counts(
    db: AsyncSession, authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    await personal.set_modes(db, {"play_count": "both"})
    await db.commit()
    t = pick(scanned, "mp3")
    tid = t.id
    done = await run(db, "write_tags", {"track_id": tid, "changes": {"title": ["A"]}})
    # Three plays that still wait to be written to the file.
    await personal.set_in_database(db, tid, 1, {"play_count": 3}, source="play")
    await db.commit()
    await run(db, "undo", {"change_set_id": done["change_set_id"]})
    db.expire_all()
    assert (await personal.db_values(db, 1, tid))["play_count"] == 3


async def test_a_drive_error_fails_the_file_and_not_the_plan(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, b = pick(scanned, "mp3"), pick(scanned, "flac")
    a_id = a.id
    plan = await make_plan(db, [title_item(a, "A new"), title_item(b, "B new")])
    write = writer.write_tags

    async def flaky(db: AsyncSession, track: Track, *args: Any, **kw: Any) -> Any:
        if track.id == a_id:
            drive_error()
        return await write(db, track, *args, **kw)

    monkeypatch.setattr(writer, "write_tags", flaky)
    out = await apply(authed, db, plan.id)
    assert out["status"] == "partial"
    assert (out["result"]["applied"], out["result"]["failed"]) == (1, 1)


async def test_a_plan_whose_job_breaks_is_not_left_applying(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plan = await make_plan(db, [title_item(pick(scanned, "mp3"), "A new")])
    pid = plan.id

    async def broken(*_: Any, **__: Any) -> Any:
        raise RuntimeError("bug")

    monkeypatch.setattr(writer, "write_tags", broken)
    assert (await authed.post(f"/api/plans/{pid}/approve")).status_code == 202
    await run_queued(db)
    assert (await authed.get(f"/api/plans/{pid}")).json()["status"] == "failed"


async def test_album_edit_applies_its_tags_and_its_cover(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path
) -> None:
    """Edit Album makes two plans for the same files, both before either is applied."""
    t = pick(scanned, "flac")
    tid, path = t.id, music / t.relative_path
    plan_a = (await make_plan(db, [title_item(t, "New")])).id
    t = await fresh(db, tid)
    plan = await plans.new_plan(db, 1, "art", "Cover", {})
    image = await plans.add_image(db, plan, jpeg())
    old = await asyncio.to_thread(writer.read_embedded_art, path)
    digest = writer.art_digest(old)
    await plans.add_items(
        db,
        plan,
        [
            plans.NewItem(
                t,
                "art",
                {
                    "art": {
                        "old": [digest] if digest else None,
                        "new": [writer.art_digest(image.data)],
                    }
                },
                image_id=image.id,
            )
        ],
    )
    await db.commit()
    plan_b = plan.id
    for pid in (plan_a, plan_b):
        assert (await authed.post(f"/api/plans/{pid}/approve")).status_code == 202
    await run_queued(db)
    for pid in (plan_a, plan_b):
        got = (await authed.get(f"/api/plans/{pid}")).json()
        assert got["status"] == "applied", got["result"]
    assert read_file(path).title == "New"


async def test_read_only_mode_refuses_undoing_a_plan(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    plan = await make_plan(db, [title_item(pick(scanned, "mp3"), "A new")])
    pid = plan.id
    assert (await apply(authed, db, pid))["status"] == "applied"
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    r = await authed.post(f"/api/plans/{pid}/undo")
    assert r.status_code == 409 and "read-only" in r.json()["detail"]


async def test_empty_trash_waits_for_a_job_that_is_being_claimed(authed: AsyncClient) -> None:
    async with get_sessionmaker()() as other:
        await other.execute(select(func.pg_advisory_xact_lock(queue.CLAIM_LOCK)))
        emptying = asyncio.create_task(authed.post("/api/library/trash/empty"))
        done, _ = await asyncio.wait({emptying}, timeout=1)
        assert not done
        await queue.enqueue(other, "apply_plan", {})
        await other.commit()
    r = await emptying
    assert r.status_code == 409, r.text


async def test_flush_reports_a_file_that_cannot_be_written(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.library import plays

    await personal.set_modes(db, {"play_count": "both"})
    t = pick(scanned, "mp3")
    tid = t.id
    await personal.set_in_database(db, tid, 1, {"play_count": 3}, source="play")
    await db.execute(update(PersonalMetadata).values(file_pending=True))
    await db.commit()

    async def in_use(*_: Any, **__: Any) -> Any:
        raise writer.FileInUse("The file is in use by another program.")

    monkeypatch.setattr(writer, "write_tags", in_use)
    assert await plays.flush_tick(db) is not None
    job = (await run_queued(db))[-1]
    assert job.status == "done", job.error
    assert job.result == {
        "written": 0,
        "failed": [{"track_id": tid, "error": "The file is in use by another program."}],
    }


async def test_auto_organise_goes_on_after_a_refused_convert_plan(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.library import convert

    ids = [t.id for t in scanned.values()]
    for key, value in {
        "organiser.auto_on_new": True,
        "organiser.auto_convert": True,
        "organiser.auto_convert_from": ["flac"],
        "organiser.auto_convert_format": "mp3",
        "organiser.auto_convert_quality": "320",
    }.items():
        await settings_service.set_value(db, key, value)

    async def refused(*_: Any, **__: Any) -> Any:
        raise plans.PlanError("Nothing to convert.")

    monkeypatch.setattr(convert, "build_plan", refused)
    await queue.enqueue(db, "auto_organise", {"track_ids": ids, "new_ids": ids})
    await db.commit()
    job = next(j for j in await run_queued(db) if j.type == "auto_organise")
    assert job.status == "done", job.error
    assert job.result and job.result["convert_reason"] == "Nothing to convert."


async def test_migration_closes_plans_left_applying(db: AsyncSession, authed: AsyncClient) -> None:
    dead = Job(type="apply_plan", payload={}, status="failed")
    live = Job(type="apply_plan", payload={}, status="running")
    db.add_all([dead, live])
    await db.flush()
    stuck = ChangePlan(user_id=1, source="batch", title="Stuck", status="applying", job_id=dead.id)
    busy = ChangePlan(user_id=1, source="batch", title="Busy", status="applying", job_id=live.id)
    db.add_all([stuck, busy])
    await db.commit()
    stuck_id, busy_id = stuck.id, busy.id
    await db.close()

    cfg = alembic_config()
    await asyncio.to_thread(command.downgrade, cfg, "d7a2f4b81c39")
    await asyncio.to_thread(command.upgrade, cfg, "head")
    rows = await db.execute(text("SELECT id, status FROM change_plans"))
    assert {r.id: r.status for r in rows} == {stuck_id: "failed", busy_id: "applying"}


def test_undo_handles_every_name_the_log_uses() -> None:
    """A new kind of history entry must be added to LOG_NAMES, or a tag could imitate it."""
    source = Path(edits.__file__).read_text(encoding="utf-8")
    for name in writer.LOG_NAMES - {"sidecars"}:
        assert f'"{name}"' in source, name
