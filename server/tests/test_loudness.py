"""Measured loudness of tracks without gain tags (PROJECT.md decision 235)."""

from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import queue, worker
from app.library import loudness
from app.library.jobs import request_scan
from app.library.models import Track
from app.models import Job
from tests.conftest import pick


def test_reads_ffmpegs_summary() -> None:
    report = "x\n[Parsed_ebur128_0 @ 1] Summary:\n  I:  {} LUFS\n  Sample peak:\n  Peak:  {} dBFS\n"
    assert loudness.parse(report.format("-21.8", "-6.0")) == (-21.8, pytest.approx(0.501, abs=1e-3))
    assert loudness.parse(report.format("-70.0", "-inf")) == (-70.0, 0.0)
    with pytest.raises(loudness.LoudnessError):
        loudness.parse("Invalid data found when processing input")
    assert loudness.gain(Track(loudness=-12.0, loudness_peak=1.0)) == (-6.0, 1.0)
    assert loudness.gain(Track(loudness=-70.0, loudness_peak=0.0)) == (None, None)  # silence


async def _jobs(db: AsyncSession) -> list[str]:
    rows = await db.execute(select(Job.type).where(Job.status == "queued").order_by(Job.id))
    return list(rows.scalars())


async def test_measures_only_untagged_tracks_and_only_when_on(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    while await worker.run_once("w"):  # the hash job
        pass
    assert await _jobs(db) == []
    r = await authed.put("/api/library/settings", json={"measure_loudness": True})
    assert r.status_code == 200 and r.json()["measure_loudness"] is True
    assert await _jobs(db) == ["measure_loudness"]
    before = (await authed.get("/api/library/loudness")).json()
    assert before["left"] == before["untagged"] > 0
    assert not await worker.run_once("main")  # only its own lane takes it
    assert await worker.run_once("measure", measure=True)
    assert (await authed.get("/api/library/loudness")).json()["left"] == 0

    db.expire_all()
    rows = list((await db.execute(select(Track))).scalars())
    tagged = [t for t in rows if "replaygain_track_gain" in t.tags]
    assert tagged and all(t.loudness is None and t.loudness_hash is None for t in tagged)
    t = next(t for t in rows if t.loudness is not None and t.loudness > loudness.SILENT)
    info = (await authed.post(f"/api/tracks/{t.id}/stream")).json()["replaygain"]
    assert info["track_gain"] == pytest.approx(-18 - (t.loudness or 0), abs=0.01)
    assert info["track_peak"] == pytest.approx(t.loudness_peak)

    # A scan that reads the file again keeps it, and nothing is due until the audio changes.
    db.expunge_all()
    await request_scan(db, full=True)
    await db.commit()
    while await worker.run_once("w"):
        pass
    again = await db.get(Track, t.id)
    assert again is not None and again.loudness == t.loudness
    assert await _jobs(db) == []
    await db.execute(update(Track).where(Track.id == t.id).values(audio_hash="md5:new"))
    await loudness.enqueue_if_needed(db)
    await db.commit()
    assert await _jobs(db) == ["measure_loudness"]


async def test_album_gain_needs_every_track(db: AsyncSession, scanned: dict[str, Track]) -> None:
    t = pick(scanned, "flac")
    assert t.album_id is not None
    tracks = list((await db.execute(select(Track).where(Track.album_id == t.album_id))).scalars())
    for x in tracks:
        x.loudness, x.loudness_peak = -14.0, 0.9
    await db.commit()
    assert await loudness.album_gain(db, t.album_id) == (-4.0, 0.9)
    tracks[0].loudness = None
    await db.commit()
    assert await loudness.album_gain(db, t.album_id) == (None, None)


async def test_gives_way_to_file_changes(db: AsyncSession, scanned: dict[str, Track]) -> None:
    """It reads files, so no file job starts while it runs, as with a scan."""
    await settings_service.set_value(db, loudness.SETTING, True)
    await queue.enqueue(db, loudness.JOB, priority=9)
    await queue.enqueue(db, "write_tags")
    await db.commit()
    assert await queue.claim(db, "m", measure=True) is not None
    assert await queue.claim(db, "f", files=True) is None


async def test_a_broken_file_is_not_measured(tmp_path: Path) -> None:
    bad = tmp_path / "bad.flac"
    bad.write_bytes(b"not music")
    with pytest.raises(loudness.LoudnessError):
        await loudness.measure(bad)
