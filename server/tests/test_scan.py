import os
import shutil
from pathlib import Path
from typing import Any

import mutagen
import pytest
from httpx import AsyncClient
from mutagen.id3 import TIT2
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.jobs import queue
from app.jobs.context import JobCancelled, JobContext
from app.library import jobs as library_jobs
from app.library import personal
from app.library.models import (
    Album,
    LibraryRoot,
    ScanError,
    ScanRun,
    Track,
)
from app.models import Job

NIGHT_SHIFT = "The Synthetics/2021 - Night Shift"


async def run_job(db: AsyncSession, job_type: str, payload: dict[str, Any] | None = None) -> Any:
    job = await queue.enqueue(db, job_type, payload or {})
    await db.commit()
    ctx = JobContext(job.id, job.payload)
    handler = library_jobs.scan if job_type == "scan" else library_jobs.hash_tracks
    return ctx, await handler(ctx)


async def tracks(db: AsyncSession) -> dict[str, Track]:
    db.expire_all()
    return {t.relative_path: t for t in (await db.execute(select(Track))).scalars()}


async def last_run(db: AsyncSession) -> ScanRun:
    db.expire_all()
    return (await db.execute(select(ScanRun).order_by(ScanRun.id.desc()).limit(1))).scalar_one()


def manifest_paths(manifest: list[dict[str, Any]]) -> set[str]:
    return {t["path"] for t in manifest}


async def test_full_scan_indexes_every_track(
    db: AsyncSession, root: LibraryRoot, music: Path, manifest: list[dict[str, Any]]
) -> None:
    (music / "broken.mp3").write_bytes(b"not audio at all" * 50)
    (music / ".hidden.mp3").write_bytes(b"x")
    (music / "Thumbs.db").write_bytes(b"x")
    (music / "notes.txt").write_text("ignore me")

    ctx, result = await run_job(db, "scan", {"full": True})

    found = await tracks(db)
    assert set(found) == manifest_paths(manifest)
    assert all(t.status == "present" for t in found.values())
    run = await last_run(db)
    assert run.status == "done"
    assert run.added == len(manifest)
    assert run.files_seen == len(manifest) + 1  # + broken.mp3
    assert run.error_count == 1
    errors = (await db.execute(select(ScanError))).scalars().all()
    assert [e.relative_path for e in errors] == ["broken.mp3"]
    assert result["runs"][0]["status"] == "done"

    job = await db.get(Job, ctx.job_id)
    assert job is not None and job.progress is not None
    assert job.progress["done"] == job.progress["total"]
    hash_jobs = (await db.execute(select(Job).where(Job.type == "hash_tracks"))).scalars().all()
    assert len(hash_jobs) == 1


async def test_albums_group_as_expected(db: AsyncSession, root: LibraryRoot) -> None:
    await run_job(db, "scan", {"full": True})
    db.expire_all()
    albums = {(a.album_artist, a.title): a for a in (await db.execute(select(Album))).scalars()}

    # One release ID on one track must not split the album from its siblings.
    signal = albums[("Test Tones", "Signal Path")]
    assert signal.track_count == 7  # 6 + the duplicate copy in another folder
    assert albums[("The Synthetics", "Night Shift")].track_count == 6  # + untitled stray

    two_sides = albums[("Orchestra of Tones", "Two Sides")]
    assert (two_sides.track_count, two_sides.disc_count) == (6, 2)

    comp = albums[("Various Artists", "Various Tones Vol. 1")]
    assert comp.is_compilation and comp.track_count == 5

    band = albums[("The Band", "Mixed Feelings")]
    other = albums[("Band, The", "Mixed Feelings")]
    kinds = {i["type"]: i for i in band.issues}
    assert kinds["mixed_years"]["values"] == [2018, 2019]
    assert kinds["mixed_genres"]["values"] == ["Rock", "rock"]
    assert kinds["split_album"]["other_album_ids"] == [other.id]
    assert {i["type"] for i in other.issues} == {"split_album"}

    no_album = (await tracks(db))["Unsorted/no album.mp3"]
    assert no_album.album_id is None


async def test_untagged_various_artists_folder_is_one_album(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    # No album artist and no compilation flag: one folder, one album title, three artists.
    mix = music / "Mixtape"
    mix.mkdir()
    for i, artist in enumerate(["Alpha", "Beta", "Gamma"], start=1):
        dest = mix / f"0{i}.mp3"
        shutil.copy(music / NIGHT_SHIFT / f"0{i} Track {i}.mp3", dest)
        f = mutagen.File(dest, easy=True)
        assert f is not None
        for key in ("albumartist", "compilation"):
            f.pop(key, None)
        f["album"] = "Summer Mix"
        f["artist"] = artist
        f.save()

    await run_job(db, "scan", {"full": True})
    db.expire_all()
    albums = (await db.execute(select(Album).where(Album.title == "Summer Mix"))).scalars().all()
    assert [(a.album_artist, a.track_count, a.is_compilation) for a in albums] == [
        ("Various Artists", 3, True)
    ]
    # A one-artist album without an album artist still takes the track artist.
    assert (await tracks(db))[f"{NIGHT_SHIFT}/01 Track 1.mp3"].album_id is not None
    night = (await db.execute(select(Album).where(Album.title == "Night Shift"))).scalars().all()
    assert {a.album_artist for a in night} == {"The Synthetics"}


async def test_release_ids_split_folders_not_tracks_in_one_folder(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    # One folder whose tracks carry two release IDs (re-tagged in part) stays one album; the
    # same title in another folder with its own ID is another release.
    ids = ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"]
    for folder, tagged in (("Release A", [ids[0], ids[0], ids[1]]), ("Release B", [ids[1]] * 2)):
        (music / folder).mkdir()
        for i, mbid in enumerate(tagged, start=1):
            dest = music / folder / f"0{i}.mp3"
            shutil.copy(music / NIGHT_SHIFT / f"0{i} Track {i}.mp3", dest)
            f = mutagen.File(dest, easy=True)
            assert f is not None
            f["album"] = "Twice"
            f["albumartist"] = "Pair"
            f["musicbrainz_albumid"] = mbid
            f.save()

    await run_job(db, "scan", {"full": True})
    db.expire_all()
    albums = (await db.execute(select(Album).where(Album.title == "Twice"))).scalars().all()
    assert sorted((a.track_count, a.mb_release_id) for a in albums) == [(2, ids[1]), (3, ids[0])]


async def test_incremental_scan_skips_unchanged_files(
    db: AsyncSession, root: LibraryRoot, monkeypatch: pytest.MonkeyPatch
) -> None:
    await run_job(db, "scan", {"full": True})
    reads: list[Path] = []
    real = library_jobs.read_file
    monkeypatch.setattr(library_jobs, "read_file", lambda p: reads.append(p) or real(p))

    await run_job(db, "scan")

    run = await last_run(db)
    assert (run.kind, run.status, run.added, run.changed, run.removed) == (
        "incremental",
        "done",
        0,
        0,
        0,
    )
    assert run.unchanged == run.files_seen
    assert reads == []


async def test_changed_file_is_reread(db: AsyncSession, root: LibraryRoot, music: Path) -> None:
    await run_job(db, "scan")
    rel = f"{NIGHT_SHIFT}/02 Track 2.mp3"
    before = (await tracks(db))[rel]
    audio = mutagen.File(music / rel)  # type: ignore[attr-defined]
    assert audio is not None and audio.tags is not None
    audio.tags.add(TIT2(encoding=3, text="Neon"))
    audio.save()
    st = (music / rel).stat()
    os.utime(music / rel, (st.st_atime, st.st_mtime + 5))

    await run_job(db, "scan")

    after = (await tracks(db))[rel]
    assert after.id == before.id
    assert after.title == "Neon"
    run = await last_run(db)
    assert (run.added, run.changed, run.removed) == (0, 1, 0)


async def test_removed_file_is_kept_as_missing(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await run_job(db, "scan")
    rel = f"{NIGHT_SHIFT}/03 Track 3.mp3"
    (music / rel).unlink()

    await run_job(db, "scan")

    t = (await tracks(db))[rel]
    assert t.status == "missing" and t.missing_since is not None
    assert (await last_run(db)).removed == 1
    album = await db.get(Album, (await tracks(db))[f"{NIGHT_SHIFT}/01 Track 1.mp3"].album_id)
    assert album is not None and album.track_count == 5


async def test_a_scan_copes_with_a_very_large_number_of_missing_files(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await run_job(db, "scan")
    [source] = (await db.execute(select(Track).limit(1))).scalars()
    skip = {"id", "relative_path", "album_id"}
    names = [c.name for c in Track.__table__.columns if c.name not in skip and c.computed is None]
    cols = ", ".join(names)
    await db.execute(
        text(
            f"INSERT INTO tracks (relative_path, {cols}) "  # noqa: S608 (column names)
            f"SELECT 'gone/' || n || '.mp3', {cols} FROM tracks, generate_series(1, 33000) n "
            "WHERE id = :id"
        ),
        {"id": source.id},
    )
    await db.commit()

    await run_job(db, "scan")

    run = await last_run(db)
    assert run.status == "done" and run.removed == 33_000


async def test_rename_and_move_keep_the_track_id(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await run_job(db, "scan")
    _, hashed = await run_job(db, "hash_tracks")
    assert hashed["hashed"] > 30
    before = await tracks(db)
    renamed_from, renamed_to = f"{NIGHT_SHIFT}/02 Track 2.mp3", f"{NIGHT_SHIFT}/Fluorescent.mp3"
    moved_from, moved_to = f"{NIGHT_SHIFT}/04 Track 4.mp3", "Elsewhere/04 Track 4.mp3"
    (music / renamed_from).rename(music / renamed_to)
    (music / "Elsewhere").mkdir()
    (music / moved_from).rename(music / moved_to)

    await run_job(db, "scan")
    mid = await tracks(db)
    assert mid[renamed_from].status == "missing" and mid[renamed_to].status == "present"

    _, result = await run_job(db, "hash_tracks")

    assert result["moved"] == 2
    after = await tracks(db)
    assert renamed_from not in after and moved_from not in after
    assert after[renamed_to].id == before[renamed_from].id
    assert after[moved_to].id == before[moved_from].id
    assert after[moved_to].status == "present" and after[moved_to].folder == "Elsewhere"
    assert after[moved_to].missing_since is None
    assert after[moved_to].album_id == before[moved_from].album_id or after[moved_to].album_id
    count = (await db.execute(select(func.count()).select_from(Track))).scalar_one()
    assert count == len(before)


@pytest.mark.parametrize("own", ["nothing", "same rating", "its own rating", "other album"])
async def test_a_copy_takes_over_when_its_original_goes_later(
    authed: AsyncClient, db: AsyncSession, root: LibraryRoot, music: Path, own: str
) -> None:
    await run_job(db, "scan")
    await run_job(db, "hash_tracks")
    was, now = f"{NIGHT_SHIFT}/04 Track 4.mp3", "Elsewhere/04 Track 4.mp3"
    old_id = (await tracks(db))[was].id
    await personal.set_in_database(db, old_id, 1, {"rating": 80, "play_count": 3}, source="user")
    (music / "Elsewhere").mkdir()
    shutil.copy(music / was, music / now)
    if own == "other album":
        f = mutagen.File(music / now, easy=True)
        assert f is not None
        f["album"] = "The Best Of"
        f.save()
    await run_job(db, "scan")
    _, copied = await run_job(db, "hash_tracks")
    assert copied["moved"] == 0  # both are there: two files, two tracks
    new_id = (await tracks(db))[now].id
    if "rating" in own:
        rating = 80 if own == "same rating" else 20
        await personal.set_in_database(db, new_id, 1, {"rating": rating}, source="user")
        await db.commit()

    (music / was).unlink()
    await run_job(db, "scan")
    _, result = await run_job(db, "hash_tracks")

    after = await tracks(db)
    if own in ("its own rating", "other album"):
        assert result["moved"] == 0 and after[now].id == new_id
        assert after[was].status == "missing"
        return
    assert result["moved"] == 1 and was not in after
    assert after[now].id == old_id and after[now].status == "present"
    kept = await personal.db_values(db, 1, old_id)
    assert (kept["rating"], kept["play_count"]) == (80, 3)


async def test_cancelled_scan_resumes_where_it_stopped(
    db: AsyncSession, root: LibraryRoot, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(library_jobs, "BATCH", 5)
    job = await queue.enqueue(db, "scan", {"full": True})
    await db.commit()
    ctx = JobContext(job.id, job.payload)
    calls = 0

    async def cancel_on_third() -> None:
        nonlocal calls
        calls += 1
        if calls == 3:
            raise JobCancelled

    ctx.check_cancelled = cancel_on_third  # type: ignore[method-assign]
    with pytest.raises(JobCancelled):
        await library_jobs.scan(ctx)

    run = await last_run(db)
    assert run.status == "cancelled" and run.added == 10
    first = {rel: t.scanned_at for rel, t in (await tracks(db)).items()}
    assert len(first) == 10

    await run_job(db, "scan", {"full": True})

    resumed = await last_run(db)
    assert resumed.id == run.id and resumed.status == "done"
    added = resumed.added
    after = await tracks(db)
    assert len(after) > 10
    assert all(after[rel].scanned_at == at for rel, at in first.items())  # not read again
    assert added == len(after)


async def test_scan_aborts_when_the_root_disappears(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await run_job(db, "scan")
    music.rename(music.with_name("gone"))

    await run_job(db, "scan")

    run = await last_run(db)
    assert run.status == "failed" and "not available" in (run.message or "")
    assert all(t.status == "present" for t in (await tracks(db)).values())


async def test_scan_aborts_when_the_root_looks_empty(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await run_job(db, "scan")
    shutil.rmtree(music)
    music.mkdir()

    await run_job(db, "scan")

    run = await last_run(db)
    assert run.status == "failed" and "looks empty" in (run.message or "")
    assert all(t.status == "present" for t in (await tracks(db)).values())
