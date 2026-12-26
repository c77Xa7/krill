"""Converting files (MusicBee's "Convert") and deleting them, both as change plans: reviewed,
applied by a job, logged and undoable. Deleted files go to Krill's trash folder, never away."""

from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.jobs.context import JobContext
from app.library import writer
from app.library.models import Album, Track
from app.library.reader import read_embedded_art, read_file
from app.transcode import convert
from app.transcode.convert import FORMATS, Target
from tests.test_bulk import approve, items_of, undo
from tests.test_personal import run_queued

ALBUM = "Test Tones/2019 - Signal Path"


@pytest.fixture
def trash(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(get_settings(), "data_dir", tmp_path / "data")
    return tmp_path / "data" / "trash"


def album_tracks(scanned: dict[str, Track], prefix: str = ALBUM) -> list[Track]:
    return sorted((t for r, t in scanned.items() if r.startswith(prefix)), key=lambda t: t.id)


async def tracks_by_path(db: AsyncSession) -> dict[str, Track]:
    db.expire_all()
    return {t.relative_path: t for t in (await db.execute(select(Track))).scalars()}


async def plan_for(authed: AsyncClient, url: str, body: dict[str, Any]) -> dict[str, Any]:
    r = await authed.post(url, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_formats_and_qualities() -> None:
    assert Target.of("mp3") == Target("mp3", "320")
    assert Target.of("mp3", "v0").label == "MP3 VBR V0"
    assert Target.of("aac", "256").label == "AAC (.m4a) 256 kbps"
    assert Target.of("alac").spec.suffix == ".m4a"
    assert Target.of("aac").same_as(".m4a", "aac") and not Target.of("alac").same_as(".m4a", "aac")
    for bad in (("wav", None), ("mp3", "999")):
        with pytest.raises(ValueError):
            Target.of(*bad)


@pytest.mark.parametrize("fmt", list(FORMATS))
async def test_every_format_keeps_tags_and_cover(
    db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path, fmt: str
) -> None:
    src = next(t for t in album_tracks(scanned) if t.relative_path.endswith(".flac"))
    target = Target.of(fmt)
    rel = f"Converted/{fmt}/one{target.spec.suffix}"
    before = read_file(music / src.relative_path)
    art = read_embedded_art(music / src.relative_path)
    new, result = await writer.convert_track(db, src, target, rel, source="convert")
    await db.commit()
    after = read_file(music / rel)
    assert after.codec == target.spec.codec
    assert (after.title, after.artist, after.album, after.track_no, after.disc_no) == (
        before.title, before.artist, before.album, before.track_no, before.disc_no,
    )  # fmt: skip
    assert abs((after.duration or 0) - (before.duration or 0)) < 1.5
    assert (read_embedded_art(music / rel) is not None) == (art is not None)
    assert new.status == "present" and new.relative_path == rel and new.album_id
    assert result.changed == {"convert": ([src.relative_path], [rel])}
    assert (music / src.relative_path).is_file()  # the original stays
    assert not list((music / "Converted" / fmt).glob(".krill-*"))  # no temp file left


async def test_convert_album_to_mp3_deleting_originals_and_undo(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    album_id = album_tracks(scanned)[0].album_id
    tracks = sorted((t for t in scanned.values() if t.album_id == album_id), key=lambda t: t.id)
    plan = await plan_for(
        authed,
        "/api/plans/convert",
        {
            "target": {"album_ids": [album_id]},
            "format": "mp3",
            "quality": "320",
            "delete_originals": True,
        },
    )
    assert plan["title"].startswith(f"Convert {len(tracks)} files to MP3 320 kbps")
    items = await items_of(authed, plan["id"])
    assert [i["kind"] for i in items] == ["convert"] * len(tracks) + ["trash"] * len(tracks)
    first = items[0]["changes"]["convert"]
    assert first["new"] == [first["old"][0].removesuffix(".flac") + ".mp3"]

    done = await approve(authed, db, plan["id"])
    assert done["status"] == "applied", done
    now = await tracks_by_path(db)
    for t in tracks:
        mp3 = t.relative_path.removesuffix(".flac") + ".mp3"
        assert (music / mp3).is_file() and now[mp3].status == "present"
        assert not (music / t.relative_path).exists()
        assert now[t.relative_path].status == "trashed"
    assert len(list((trash / "files").rglob("*.flac"))) == len(tracks)
    assert {now[t.relative_path.removesuffix(".flac") + ".mp3"].album_id for t in tracks} != {None}

    await undo(authed, db, plan["id"])
    now = await tracks_by_path(db)
    for t in tracks:
        mp3 = t.relative_path.removesuffix(".flac") + ".mp3"
        assert (music / t.relative_path).is_file() and now[t.relative_path].status == "present"
        assert not (music / mp3).exists() and now[mp3].status == "trashed"
    assert not list((trash / "files").rglob("*.flac"))

    # The undone MP3s are in the trash, so their paths are free: converting again works (it used
    # to say "already converted" and leave the FLACs as they were).
    plan = await plan_for(
        authed,
        "/api/plans/convert",
        {"target": {"album_ids": [album_id]}, "format": "mp3", "quality": "320"},
    )
    assert "left out" not in plan["title"]
    done = await approve(authed, db, plan["id"])
    assert done["status"] == "applied", done
    now = await tracks_by_path(db)
    for t in tracks:
        mp3 = t.relative_path.removesuffix(".flac") + ".mp3"
        assert (music / mp3).is_file() and now[mp3].status == "present"
        assert (music / t.relative_path).is_file()


async def test_originals_are_kept_when_conversion_fails(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    music: Path,
    trash: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tracks = album_tracks(scanned)[:2]
    plan = await plan_for(
        authed,
        "/api/plans/convert",
        {"target": {"track_ids": [t.id for t in tracks]}, "format": "opus",
         "delete_originals": True},
    )  # fmt: skip
    paths = [t.relative_path for t in tracks]
    monkeypatch.setattr(convert, "_codec_args", lambda *_: ["-c:a", "no_such_encoder"])
    await authed.post(f"/api/plans/{plan['id']}/approve")
    await run_queued(db)
    items = await items_of(authed, plan["id"])
    assert {i["status"] for i in items if i["kind"] == "convert"} == {"failed"}
    assert "ffmpeg could not convert" in items[0]["error"]
    assert {i["status"] for i in items if i["kind"] == "trash"} == {"skipped"}
    for rel in paths:
        assert (music / rel).is_file()
    assert not list((music / ALBUM).glob(".krill-*"))


async def test_convert_into_another_folder_and_leave_out_existing(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    mixed = album_tracks(scanned, "Edge Case Ensemble")
    body = {
        "target": {"track_ids": [t.id for t in mixed]},
        "format": "mp3",
        "destination": "folder",
        "root_id": mixed[0].library_root_id,
        "pattern": "MP3/{albumartist}/{album}/{track:02} {title}",
    }
    plan = await plan_for(authed, "/api/plans/convert", body)
    flacs = [t for t in mixed if t.relative_path.endswith(".flac")]
    assert "left out:" in plan["title"] and "already MP3" in plan["title"]
    items = await items_of(authed, plan["id"])
    assert len(items) == len(flacs)
    assert all(i["changes"]["convert"]["new"][0].startswith("MP3/") for i in items)
    await approve(authed, db, plan["id"])
    for i in items:
        assert (music / i["changes"]["convert"]["new"][0]).is_file()
    # A second run finds every file converted (or MP3) already.
    r = await authed.post("/api/plans/convert", json=body)
    assert r.status_code == 409
    converted = [i["changes"]["convert"]["new"][0] for i in items]
    named = f": {', '.join(converted)}" if len(converted) <= 3 else ""
    assert r.json()["detail"] == (
        f"Nothing to convert ({len(mixed) - len(flacs)} already MP3; "
        f"{len(flacs)} already converted{named})."
    )


async def test_convert_request_is_checked(
    authed: AsyncClient, scanned: dict[str, Track], trash: Path
) -> None:
    t = album_tracks(scanned)[0]
    target = {"track_ids": [t.id]}
    r = await authed.post("/api/plans/convert", json={"target": target, "format": "wav"})
    assert r.status_code == 422
    r = await authed.post(
        "/api/plans/convert", json={"target": target, "format": "mp3", "destination": "folder"}
    )
    assert r.status_code == 409 and "library folder" in r.json()["detail"]
    r = await authed.get("/api/convert/formats")
    assert r.status_code == 200 and r.json()[0] == {
        "format": "mp3",
        "label": "MP3",
        "qualities": ["320", "256", "192", "128", "v0", "v2"],
        "lossless": False,
    }


# --- never converting up in bitrate ----------------------------------------------------------


def test_never_up_rule() -> None:
    mp3 = Target.of("mp3", "320")
    # A lossy source below the target keeps its own bitrate, rounded down to an MP3 step; an
    # average read a little under the nominal one still counts as that step.
    assert mp3.never_up("aac", 160_000) == Target("mp3", "160")
    assert mp3.never_up("aac", 157_000) == Target("mp3", "160")
    assert mp3.never_up("aac", 150_000) == Target("mp3", "128")
    assert mp3.never_up("opus", 64_000) == Target("mp3", "64")
    # At or above the target, and any lossless source: the target as it is.
    assert mp3.never_up("mp3", 320_000) == mp3
    assert mp3.never_up("vorbis", 500_000) == mp3
    assert mp3.never_up("flac", 900_000) == mp3
    assert mp3.never_up("alac", None) == mp3
    # Only up: a lossy source into a lossless format, an unknown or tiny bitrate.
    assert Target.of("flac").never_up("mp3", 320_000) is None
    assert Target.of("flac").never_up("flac", 900_000) == Target.of("flac")
    assert mp3.never_up("aac", None) is None
    assert mp3.never_up("aac", 20_000) is None
    # VBR targets compare by their typical bitrate; Vorbis steps are quality levels.
    assert Target.of("mp3", "v0").never_up("aac", 192_000) == Target("mp3", "192")
    assert Target.of("mp3", "v0").never_up("aac", 256_000) == Target("mp3", "v0")
    assert Target.of("vorbis", "q6").never_up("mp3", 128_000) == Target("vorbis", "q4")
    # A step is a valid quality when a plan item is applied, labelled like the others.
    assert Target.of("mp3", "160").label == "MP3 160 kbps"
    assert Target.of("vorbis", "q4").label == "Ogg Vorbis quality 4"


async def test_never_up_plan_converts_at_the_files_own_bitrate(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    from app.library import convert as library_convert
    from app.library import personal, plans

    m4a = next(t for t in scanned.values() if t.relative_path.endswith(".m4a"))
    mp3 = next(t for t in scanned.values() if t.relative_path.endswith(".mp3"))
    flac = next(t for t in scanned.values() if t.relative_path.endswith(".flac"))
    m4a.bitrate = 128_000  # as the test library makes it, whatever the reader averaged
    owner = await personal.owner_id(db)
    assert owner is not None
    plan = await library_convert.build_plan(
        db, owner, [m4a, mp3, flac], Target.of("mp3", "320"), never_up=True
    )
    await db.commit()
    assert "1 already MP3" in plan.title and plan.options["never_up"] is True
    items = {i["track_id"]: i for i in await items_of(authed, plan.id)}
    assert set(items) == {m4a.id, flac.id}  # the MP3 is left out
    assert items[m4a.id]["note"].startswith("MP3 128 kbps, the file's own bitrate")
    assert items[flac.id]["note"] is None  # lossless: converted at the target

    m4a_rel, flac_rel = m4a.relative_path, flac.relative_path
    done = await approve(authed, db, plan.id)
    assert done["status"] == "applied", done
    out = read_file(music / (m4a_rel.removesuffix(".m4a") + ".mp3"))
    assert out.codec == "mp3" and abs((out.bitrate or 0) - 128_000) <= 8_000, out.bitrate
    out = read_file(music / (flac_rel.removesuffix(".flac") + ".mp3"))
    assert abs((out.bitrate or 0) - 320_000) <= 8_000, out.bitrate

    # A lossy file that could only go up is left out (here, into a lossless format).
    await db.refresh(mp3)
    with pytest.raises(plans.PlanError, match="1 would only go up in bitrate"):
        await library_convert.build_plan(db, owner, [mp3], Target.of("flac"), never_up=True)


async def test_convert_library_plans(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    trash: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.library import plans

    present = [t for t in scanned.values() if t.status == "present"]
    mp3s = [t for t in present if t.relative_path.endswith(".mp3")]
    body = {"format": "mp3", "quality": "128", "never_up": True}
    r = await authed.post("/api/plans/convert-library", json=body)
    assert r.status_code == 201, r.text
    [plan] = r.json()
    assert plan["title"].startswith("Convert library: Convert ")
    assert f"{len(mp3s)} already MP3" in plan["title"]
    left = plan["options"]["left_out"]
    items = await items_of(authed, plan["id"])
    assert {i["kind"] for i in items} == {"convert"}
    assert len(items) + left == len(present)
    assert not {i["track_id"] for i in items} & {t.id for t in mp3s}

    # Bigger than the plan size limit: split into parts, each converting its own files and
    # trashing their originals.
    await authed.post(f"/api/plans/{plan['id']}/reject")
    monkeypatch.setattr(plans, "MAX_ITEMS", 6)
    r = await authed.post("/api/plans/convert-library", json=body | {"delete_originals": True})
    assert r.status_code == 201, r.text
    parts = r.json()
    assert len(parts) == -(-len(items) // 3) > 1
    assert "(part 1 of" in parts[0]["title"] and "left out" in parts[0]["title"]
    assert "left out" not in parts[1]["title"]
    seen: list[int] = []
    for p in parts:
        its = await items_of(authed, p["id"])
        conv = [i["track_id"] for i in its if i["kind"] == "convert"]
        assert conv == [i["track_id"] for i in its if i["kind"] == "trash"]
        assert len(conv) <= 3
        seen += conv
    assert sorted(seen) == sorted(i["track_id"] for i in items)

    r = await authed.post("/api/plans/convert-library", json={"format": "mp3", "quality": "999"})
    assert r.status_code == 422


async def test_auto_convert_never_up_is_on_by_default(authed: AsyncClient) -> None:
    r = await authed.get("/api/library/settings")
    assert r.status_code == 200 and r.json()["organiser_auto_convert_never_up"] is True


async def test_delete_album_to_trash_and_undo(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    album_id = album_tracks(scanned)[0].album_id
    tracks = [t for t in scanned.values() if t.album_id == album_id]
    folder = music / ALBUM
    (folder / "cover.jpg").write_bytes(b"not really a jpeg")
    plan = await plan_for(
        authed, "/api/plans/delete", {"target": {"album_ids": [tracks[0].album_id]}}
    )
    assert plan["title"] == f"Delete {len(tracks)} files (to Krill's trash folder)"
    done = await approve(authed, db, plan["id"])
    assert done["status"] == "applied" and done["result"]["folders_removed"] >= 1
    assert not folder.exists()  # the album folder went, its cover.jpg into the trash
    assert list(trash.rglob("cover.jpg"))
    now = await tracks_by_path(db)
    assert {now[t.relative_path].status for t in tracks} == {"trashed"}
    assert await db.get(Album, album_id) is None  # the album is gone from the library

    await undo(authed, db, plan["id"])
    now = await tracks_by_path(db)
    for t in tracks:
        assert (music / t.relative_path).is_file() and now[t.relative_path].status == "present"
    assert now[tracks[0].relative_path].album_id
    assert (folder / "cover.jpg").read_bytes() == b"not really a jpeg"  # the leftovers too
    assert not list(trash.rglob("cover.jpg"))


async def history(authed: AsyncClient) -> list[dict[str, Any]]:
    return (await authed.get("/api/history")).json()["items"]


async def test_history_undoes_every_step_newest_first(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    t = album_tracks(scanned)[0]
    tid, rel, title = t.id, t.relative_path, t.title
    target = {"track_ids": [tid]}
    before = read_file(music / rel)

    async def edit(value: str) -> None:
        r = await authed.post(f"/api/tracks/{tid}/tags", json={"changes": {"title": [value]}})
        assert r.status_code == 202
        assert (await run_queued(db))[-1].status == "done"

    await edit("One")
    await edit("Two")
    plan = await plan_for(authed, "/api/plans/convert", {"target": target, "format": "mp3"})
    await approve(authed, db, plan["id"])
    plan = await plan_for(authed, "/api/plans/delete", {"target": target})
    await approve(authed, db, plan["id"])
    assert not (music / rel).exists()

    steps = await history(authed)
    assert len(steps) == 4 and not any(s["gone"] for s in steps)
    # Out of order: an edit of a file that is in the trash says what to do first.
    r = await authed.post(f"/api/change-sets/{steps[-1]['id']}/undo")
    assert r.status_code == 202
    job = (await run_queued(db))[-1]
    assert job.status == "failed" and "undo its deletion first" in (job.error or "")

    for s in steps:
        r = await authed.post(f"/api/change-sets/{s['id']}/undo")
        assert r.status_code == 202, r.text
        job = (await run_queued(db))[-1]
        assert job.status == "done", job.error
    assert read_file(music / rel).tags == before.tags and before.title == title
    assert [p for p in (music / rel).parent.glob("*.mp3") if p.stem == Path(rel).stem] == []


async def test_cancelled_plan_keeps_what_was_applied_and_can_be_undone(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    music: Path,
    trash: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    tracks = album_tracks(scanned)
    files = [music / t.relative_path for t in tracks]
    body = {"target": {"track_ids": [t.id for t in tracks]}}
    # Cancelled before it starts: nothing happened.
    plan = await plan_for(authed, "/api/plans/delete", body)
    job = (await authed.post(f"/api/plans/{plan['id']}/approve")).json()
    r = await authed.post(f"/api/jobs/{job['id']}/cancel")
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert (await authed.get(f"/api/plans/{plan['id']}")).json()["status"] == "failed"

    # Cancelled after the first file.
    plan = await plan_for(authed, "/api/plans/delete", body)
    job = (await authed.post(f"/api/plans/{plan['id']}/approve")).json()
    progress = JobContext.progress

    async def then_cancel(self: JobContext, data: dict[str, Any]) -> None:
        await progress(self, data)
        await authed.post(f"/api/jobs/{job['id']}/cancel")

    with monkeypatch.context() as m:
        m.setattr(JobContext, "progress", then_cancel)
        assert (await run_queued(db))[-1].status == "cancelled"
    done = (await authed.get(f"/api/plans/{plan['id']}")).json()
    assert done["status"] == "partial" and done["result"]["applied"] == 1
    assert sum(f.exists() for f in files) == len(files) - 1
    await undo(authed, db, plan["id"])
    assert all(f.is_file() for f in files)


async def test_delete_bypassing_the_trash_is_for_good_and_cannot_be_undone(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    s = (await authed.get("/api/library/settings")).json()
    assert s["bypass_trash"] is False
    r = await authed.put("/api/library/settings", json={**s, "bypass_trash": True})
    assert r.status_code == 200
    t = album_tracks(scanned)[0]
    tid, rel = t.id, t.relative_path
    (music / ALBUM / "cover.jpg").write_bytes(b"not really a jpeg")
    plan = await plan_for(authed, "/api/plans/delete", {"target": {"track_ids": [tid]}})
    assert plan["title"] == "Delete 1 file for good"
    done = await approve(authed, db, plan["id"])
    assert done["status"] == "applied"
    assert not (music / rel).exists()
    assert not list(trash.rglob("*.*"))  # nothing went to the trash
    assert (await history(authed))[0]["gone"] is True

    r = await authed.post(f"/api/plans/{plan['id']}/undo")
    if r.status_code == 202:
        await run_queued(db)
    assert not (music / rel).exists()
    assert (await tracks_by_path(db))[rel].status == "trashed"


async def test_empty_trash(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    t = album_tracks(scanned)[0]
    rel = t.relative_path
    plan = await plan_for(authed, "/api/plans/delete", {"target": {"track_ids": [t.id]}})
    await approve(authed, db, plan["id"])
    assert (await history(authed))[0]["gone"] is False
    r = await authed.get("/api/library/trash")
    assert r.status_code == 200 and r.json()["files"] == 1 and r.json()["bytes"] > 0
    r = await authed.post("/api/library/trash/empty")
    assert r.status_code == 200 and r.json()["files"] == 1
    assert (await authed.get("/api/library/trash")).json() == {"files": 0, "bytes": 0}
    r = await authed.post(f"/api/plans/{plan['id']}/undo")
    if r.status_code == 202:
        await run_queued(db)
    assert not (music / rel).exists()  # undo cannot bring back an emptied file
    assert (await history(authed))[0]["gone"] is True  # so History offers no undo


async def test_delete_refused_in_read_only_mode(
    db: AsyncSession, scanned: dict[str, Track], music: Path, trash: Path
) -> None:
    from app import settings_service

    await settings_service.set_value(db, "library.read_only", True)
    t = album_tracks(scanned)[0]
    with pytest.raises(writer.ReadOnlyMode):
        await writer.trash_track(db, t, source="delete")
    assert (music / t.relative_path).is_file()


async def test_batch_edit_across_albums(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], trash: Path
) -> None:
    def whole(prefix: str) -> list[Track]:
        album_id = album_tracks(scanned, prefix)[0].album_id
        return [t for t in scanned.values() if t.album_id == album_id]

    a, b = whole(ALBUM), whole("The Synthetics")
    r = await authed.post(
        "/api/plans/batch",
        json={
            "target": {"album_ids": [b[0].album_id, a[0].album_id]},
            "ops": [{"op": "set", "field": "genre", "values": ["Tone"]}],
        },
    )
    assert r.status_code == 201, r.text
    items = await items_of(authed, r.json()["id"])
    assert len(items) == len(a) + len(b)
    assert items[0]["track_id"] in {t.id for t in b}  # album order as given
    r = await authed.post(
        "/api/plans/batch",
        json={
            "target": {"album_ids": [1], "track_ids": [1]},
            "ops": [{"op": "clear", "field": "x"}],
        },
    )
    assert r.status_code == 422
