"""Personal metadata service (T2.4): storage modes per format, conflict rule, migration, undo."""

from pathlib import Path
from typing import Any

import mutagen
import pytest
from httpx import AsyncClient
from mutagen.id3 import ID3, POPM
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import queue, worker
from app.jobs.context import JobContext
from app.library import edits, personal
from app.library.audio_hash import audio_hash
from app.library.models import ChangeSet, TagChange, Track
from app.library.reader import read_file
from app.models import Job, User
from tests.conftest import pick
from tests.test_scan import run_job
from tests.test_writer import FORMATS


@pytest.fixture
async def owner(db: AsyncSession) -> int:
    user = User(username="owner", password_hash="x")
    db.add(user)
    await db.commit()
    return user.id


async def set_mode(db: AsyncSession, **modes: str) -> None:
    await personal.set_modes(db, modes)
    await db.commit()


async def run_queued(db: AsyncSession) -> list[Job]:
    """Run every queued job through the worker, as in production."""
    while await worker.run_once("test"):
        pass
    db.expire_all()
    return list((await db.execute(select(Job).order_by(Job.id))).scalars())


async def fresh(db: AsyncSession, track_id: int) -> Track:
    db.expire_all()
    t = await db.get(Track, track_id)
    assert t is not None
    return t


def file_rating(path: Path) -> dict[str, list[str]]:
    tags = read_file(path).tags
    return {k: v for k, v in tags.items() if k.startswith("popm:") or k == "rating"}


# --- conversions -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tags", "rating"),
    [
        ({"popm:windows_media_player_9_series": ["196"]}, 80),
        ({"popm:musicbee": ["242"]}, 90),
        ({"popm:musicbee": ["13"]}, 10),
        ({"popm:other": ["100"]}, 60),  # WMP ranges for unknown bytes
        ({"popm:other": ["0"]}, None),
        ({"rating": ["90"]}, 90),
        ({"rating": ["87"]}, 90),
        ({"rating": ["0"]}, None),
        ({"rating": ["junk"]}, None),
        ({}, None),
    ],
)
def test_rating_conventions(tags: dict[str, list[str]], rating: int | None) -> None:
    assert personal.file_value("rating", tags) == rating


def test_every_half_star_round_trips_through_popm() -> None:
    for r in range(10, 101, 10):
        assert personal._popm_rating(personal._POPM_BYTES[r]) == r


# --- storage modes, per format -----------------------------------------------------------


@pytest.mark.parametrize("mode", ["both", "file", "database"])
@pytest.mark.parametrize("fmt", FORMATS)
async def test_rating_storage_modes(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int, fmt: str, mode: str
) -> None:
    await set_mode(db, rating=mode)
    track = pick(scanned, fmt)
    tid, path = track.id, music / track.relative_path
    data, hash_before = path.read_bytes(), await audio_hash(path)

    job_id, note = await personal.update(db, track, owner, {"rating": 90})
    await db.commit()
    assert note is None
    assert (job_id is None) == (mode == "database")
    jobs = await run_queued(db)
    assert all(j.status == "done" for j in jobs), [j.error for j in jobs]

    assert (await personal.db_values(db, owner, tid))["rating"] == 90
    if mode == "database":
        assert path.read_bytes() == data
        return
    expected = (
        {"popm:windows_media_player_9_series": ["242"]} if fmt == "mp3" else {"rating": ["90"]}
    )
    assert file_rating(path) == expected
    assert await audio_hash(path) == hash_before
    if fmt == "m4a":
        assert "----:com.apple.iTunes:RATING" in mutagen.File(path).tags  # type: ignore[attr-defined]


@pytest.mark.parametrize("fmt", FORMATS)
async def test_statistics_in_files(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int, fmt: str
) -> None:
    await set_mode(db, loved="file", play_count="both")
    track = pick(scanned, fmt)
    tid, path = track.id, music / track.relative_path
    await personal.update(db, track, owner, {"loved": True, "play_count": 12})
    await db.commit()
    await run_queued(db)
    tags = read_file(path).tags
    assert (tags["loved"], tags["play_count"]) == (["1"], ["12"])
    values = await personal.db_values(db, owner, tid)
    assert (values["loved"], values["play_count"]) == (True, 12)


async def test_existing_musicbee_popm_is_updated(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    track = pick(scanned, "mp3")
    path, tid, root_id = music / track.relative_path, track.id, track.library_root_id
    id3 = ID3(path)
    id3.add(POPM(email="MusicBee", rating=128, count=3))
    id3.save()
    await run_job(db, "scan", {"root_id": root_id})
    assert (await personal.db_values(db, owner, tid))["rating"] == 60  # imported from the file

    await personal.update(db, await fresh(db, tid), owner, {"rating": 100})
    await db.commit()
    await run_queued(db)
    frames = ID3(path).getall("POPM")
    assert [(f.email, f.rating, f.count) for f in frames] == [("MusicBee", 255, 3)]


# --- read-only mode ----------------------------------------------------------------------


async def test_read_only_keeps_both_mode_in_the_database(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    track = pick(scanned, "flac")
    data = (music / track.relative_path).read_bytes()
    job_id, note = await personal.update(db, track, owner, {"rating": 70})
    await db.commit()
    assert job_id is None and note and "read-only" in note
    assert (await personal.db_values(db, owner, track.id))["rating"] == 70
    assert (music / track.relative_path).read_bytes() == data

    await set_mode(db, rating="file")
    with pytest.raises(personal.PersonalError, match="read-only"):
        await personal.update(db, await fresh(db, track.id), owner, {"rating": 50})


# --- conflict rule -----------------------------------------------------------------------


async def test_outside_change_wins_and_both_values_are_logged(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    track = pick(scanned, "flac")
    tid, root_id, path = track.id, track.library_root_id, music / track.relative_path
    await personal.set_in_database(db, tid, owner, {"rating": 80}, source="user")
    await db.commit()

    audio = mutagen.File(path)  # type: ignore[attr-defined]
    assert audio is not None
    audio["RATING"] = "40"  # another program edits the file
    audio.save()
    await run_job(db, "scan", {"root_id": root_id})

    assert (await personal.db_values(db, owner, tid))["rating"] == 40
    logged = (
        await db.execute(
            select(TagChange)
            .join(ChangeSet)
            .where(ChangeSet.track_id == tid, ChangeSet.source == "system")
        )
    ).scalar_one()
    assert (logged.field, logged.old_value, logged.new_value) == ("rating", ["80"], ["40"])


async def test_unchanged_file_gets_the_database_value_on_a_full_scan(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    track = pick(scanned, "ogg")
    tid, root_id, path = track.id, track.library_root_id, music / track.relative_path
    await personal.set_in_database(db, tid, owner, {"rating": 30}, source="user")
    await db.commit()

    await run_job(db, "scan", {"root_id": root_id, "full": True})
    jobs = await run_queued(db)
    rewrite = [j for j in jobs if j.type == "personal_write"]
    assert len(rewrite) == 1 and rewrite[0].payload == {"track_ids": [tid]}
    assert rewrite[0].status == "done", rewrite[0].error
    assert read_file(path).tags["rating"] == ["30"]


async def test_scans_never_remove_a_file_value(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    """Database empty, file rated, file unchanged: the file value is imported, not erased."""
    from app.library import writer

    track = pick(scanned, "m4a")
    tid, root_id = track.id, track.library_root_id
    await writer.write_tags(db, track, {"rating": ["70"]}, source="user")
    await db.commit()
    await run_job(db, "scan", {"root_id": root_id, "full": True})
    assert (await personal.db_values(db, owner, tid))["rating"] == 70
    assert not [j for j in await run_queued(db) if j.type == "personal_write"]


# --- undo --------------------------------------------------------------------------------


async def test_database_only_change_is_undoable(
    db: AsyncSession, scanned: dict[str, Track], owner: int
) -> None:
    track = pick(scanned, "mp3")
    tid = track.id
    await personal.update(db, track, owner, {"loved": True})
    await db.commit()
    cs_id = (await db.execute(select(ChangeSet.id).where(ChangeSet.track_id == tid))).scalar_one()

    await personal.update(db, await fresh(db, tid), owner, {"loved": False})
    await db.commit()
    with pytest.raises(Exception, match="changed since"):
        await edits.undo_change_set(db, cs_id, user_id=owner, job_id=None)
    await db.rollback()

    latest = (
        await db.execute(select(func.max(ChangeSet.id)).where(ChangeSet.track_id == tid))
    ).scalar_one()
    await edits.undo_change_set(db, latest, user_id=owner, job_id=None)
    await db.commit()
    assert (await personal.db_values(db, owner, tid))["loved"] is True


async def test_undo_of_a_file_rating_restores_file_and_database(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    track = pick(scanned, "flac")
    tid, path = track.id, music / track.relative_path
    await personal.update(db, track, owner, {"rating": 50})
    await db.commit()
    jobs = await run_queued(db)
    cs_id = jobs[-1].result["change_set_id"]  # type: ignore[index]

    await edits.undo_change_set(db, cs_id, user_id=owner, job_id=None)
    await db.commit()
    assert "rating" not in read_file(path).tags
    assert (await personal.db_values(db, owner, tid))["rating"] is None


# --- migration ---------------------------------------------------------------------------


async def migrate(db: AsyncSession, **payload: Any) -> dict[str, Any]:
    job = await queue.enqueue(db, "personal_migrate", payload)
    await db.commit()
    return await personal.personal_migrate_job(JobContext(job.id, payload))


async def test_migration_to_files_dry_run_lists_exact_changes(
    db: AsyncSession, music: Path, scanned: dict[str, Track], owner: int
) -> None:
    await set_mode(db, rating="database")
    a, b = pick(scanned, "mp3"), pick(scanned, "opus")
    ids, paths = [a.id, b.id], [music / a.relative_path, music / b.relative_path]
    for tid, r in zip(ids, (80, 20), strict=True):
        await personal.set_in_database(db, tid, owner, {"rating": r}, source="user")
    await db.commit()
    before = [p.read_bytes() for p in paths]

    plan = await migrate(db, field="rating", direction="to_files", dry_run=True)
    assert plan["total"] == 2 and not plan["truncated"]
    assert [(c["track_id"], c["from"], c["to"]) for c in plan["changes"]] == [
        (ids[0], None, ["80"]),
        (ids[1], None, ["20"]),
    ]
    assert [p.read_bytes() for p in paths] == before  # a dry run changes nothing

    done = await migrate(db, field="rating", direction="to_files", dry_run=False)
    assert (done["applied"], done["failed"]) == (2, [])
    assert file_rating(paths[0]) == {"popm:windows_media_player_9_series": ["196"]}
    assert file_rating(paths[1]) == {"rating": ["20"]}


async def test_migration_to_database(
    db: AsyncSession, scanned: dict[str, Track], owner: int
) -> None:
    from app.library import writer

    await set_mode(db, rating="database")
    track = pick(scanned, "flac")
    tid = track.id
    await writer.write_tags(db, track, {"rating": ["60"]}, source="user")
    await db.commit()
    plan = await migrate(db, field="rating", direction="to_database", dry_run=True)
    assert [(c["track_id"], c["from"], c["to"]) for c in plan["changes"]] == [(tid, None, ["60"])]
    assert (await personal.db_values(db, owner, tid))["rating"] is None

    await migrate(db, field="rating", direction="to_database", dry_run=False)
    assert (await personal.db_values(db, owner, tid))["rating"] == 60


# --- API ---------------------------------------------------------------------------------


async def test_personal_api(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    track = pick(scanned, "flac")
    r = await authed.put(f"/api/tracks/{track.id}/personal", json={"rating": 85})
    assert r.status_code == 422  # half stars only

    r = await authed.put(f"/api/tracks/{track.id}/personal", json={"loved": True})
    assert r.status_code == 200, r.text
    assert r.json()["values"]["loved"] is True and r.json()["job"] is None

    r = await authed.put(f"/api/tracks/{track.id}/personal", json={"rating": 90})
    body = r.json()
    assert body["job"]["type"] == "personal_write"  # rating is in "both" by default
    assert await worker.run_once("t")
    detail = (await authed.get(f"/api/tracks/{track.id}")).json()
    assert detail["personal"]["rating"] == 90 and detail["personal"]["loved"] is True

    modes = (await authed.get("/api/personal/settings")).json()
    assert modes == {
        "rating": "both",
        "loved": "database",
        "play_count": "database",
        "skip_count": "database",
        "last_played": "database",
    }
    r = await authed.put("/api/personal/settings", json=modes | {"loved": "file"})
    assert r.json()["loved"] == "file"
    assert (
        await authed.put("/api/personal/settings", json=modes | {"loved": "x"})
    ).status_code == 422

    r = await authed.post(
        "/api/personal/migrate", json={"field": "loved", "direction": "to_files", "dry_run": True}
    )
    assert r.status_code == 202
    while await worker.run_once("t"):
        pass
    job = (await authed.get(f"/api/jobs/{r.json()['id']}")).json()
    assert job["status"] == "done", job
    assert job["result"]["total"] == 1
    assert job["result"]["changes"][0]["to"] == ["1"]
