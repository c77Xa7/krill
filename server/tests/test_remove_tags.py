"""Settings, File Management, Removing Tags: whole tags out of every file, and back with undo."""

from pathlib import Path

import pytest
from httpx import AsyncClient
from mutagen.id3 import ID3, TLEN, TSSE, TSST, TXXX
from mutagen.mp4 import MP4, MP4FreeForm
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import plans
from app.library.audio_hash import audio_hash
from app.library.models import Track
from app.library.reader import read_file
from tests.conftest import pick
from tests.test_bulk import approve, undo
from tests.test_scan import run_job

ODD = ["", "encoder", "tlen", "tsst", "catalog_#", "purd", "discogs_votes"]


async def test_tags_leave_every_file_and_come_back(
    authed: AsyncClient,
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mp3, m4a = pick(scanned, "mp3"), pick(scanned, "m4a")
    root_id = mp3.library_root_id
    a, b = music / mp3.relative_path, music / m4a.relative_path
    id3 = ID3(a)
    id3.add(TLEN(encoding=3, text=["1000"]))
    id3.add(TSSE(encoding=3, text=["LAME"]))
    id3.add(TSST(encoding=3, text=["Side A"]))
    id3.add(TXXX(encoding=3, desc="", text=["nameless"]))
    id3.add(TXXX(encoding=3, desc="Catalog #", text=["X1"]))
    id3.add(TXXX(encoding=3, desc="RATING WMP", text=["5"]))
    id3.save(a)
    mp4 = MP4(b)
    assert mp4.tags is not None
    mp4.tags["\xa9too"] = ["iTunes"]
    mp4.tags["purd"] = ["2010-01-01"]
    mp4.tags["----:com.apple.iTunes:DISCOGS_VOTES"] = [MP4FreeForm(b"7")]
    mp4.save()
    await run_job(db, "scan", {"root_id": root_id})
    before = {p: (read_file(p).tags, await audio_hash(p)) for p in (a, b)}
    frames = set(ID3(a))

    listed = {t["name"]: t for t in (await authed.get("/api/library/tags")).json()}
    assert set(ODD) < set(listed)
    assert listed["tlen"] == {"name": "tlen", "tracks": 1, "example": "1000", "used": False}
    assert listed["title"]["used"] and not listed["encoder"]["used"]
    assert not {"rating", "tracknumber", "lyrics"} & set(listed)

    for bad in ("rating", "popm:musicbee", "tracknumber"):
        r = await authed.post("/api/plans/remove-tags", json={"tags": ["tlen", bad]})
        assert r.status_code == 409, bad
    r = await authed.post("/api/plans/remove-tags/count", json={"tags": ODD})
    files = r.json()["tracks"]
    assert files >= 2

    # More files than one plan holds: several plans.
    monkeypatch.setattr(plans, "MAX_ITEMS", files - 1)
    r = await authed.post("/api/plans/remove-tags", json={"tags": ODD})
    assert r.status_code == 201, r.text
    built = r.json()
    assert [p["counts"]["total"] for p in built] == [files - 1, 1]
    assert built[1]["title"].endswith("and 2 more (1 file, part 2 of 2)")
    for p in built:
        assert (await approve(authed, db, p["id"]))["status"] == "applied"
    for p, (tags, audio) in before.items():
        assert read_file(p).tags == {k: v for k, v in tags.items() if k not in ODD}
        assert await audio_hash(p) == audio
    assert not set(ODD) & {t["name"] for t in (await authed.get("/api/library/tags")).json()}
    r = await authed.post("/api/plans/remove-tags", json={"tags": ["tlen"]})
    assert r.status_code == 409

    # Undo puts them back, in the frames they came from.
    for p in reversed(built):
        await undo(authed, db, p["id"])
    for p, (tags, audio) in before.items():
        assert read_file(p).tags == tags
        assert await audio_hash(p) == audio
    # Only a custom tag's spelling is Krill's own afterwards.
    assert set(ID3(a)) == (frames - {"TXXX:Catalog #"}) | {"TXXX:catalog_#"}
    after = MP4(b).tags
    assert after is not None and after["purd"] == ["2010-01-01"] and after["\xa9too"] == ["iTunes"]
