"""MusicBee import (T5.5) against a synthetic MusicBee-style XML built from the test library."""

import plistlib
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import musicbee
from app.library.models import ChangePlan, PersonalMetadata, Playlist, PlaylistEntry, Track
from app.models import User
from tests.test_personal import run_queued

ADDED = datetime(2015, 3, 1, 12, 0, 0)
PLAYED = datetime(2024, 6, 2, 8, 30, 0)


@pytest.fixture(autouse=True)
def imports_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    d = tmp_path / "imports"
    monkeypatch.setattr(musicbee, "imports_dir", lambda: d)
    return d


def url(rel: str) -> str:
    return "file://localhost/" + quote(f"D:/Music/lib/{rel}")


def library_xml(scanned: dict[str, Track]) -> tuple[bytes, dict[str, int]]:
    """Four tracks by path, one whose file moved (same tags and length), one unknown, one with
    no location; a playlist, the master library and a folder."""
    t = [tr for _, tr in sorted(scanned.items()) if tr.title and tr.duration][:5]
    a, b, c, d, moved = t
    tracks: dict[str, dict[str, Any]] = {
        "1": {"Track ID": 1, "Name": a.title, "Location": url(a.relative_path), "Rating": 90,
              "Play Count": 7, "Skip Count": 1, "Play Date UTC": PLAYED, "Date Added": ADDED,
              "Loved": True},
        "2": {"Track ID": 2, "Name": b.title, "Location": url(b.relative_path), "Rating": 60,
              "Rating Computed": True, "Play Count": 3},
        "3": {"Track ID": 3, "Name": c.title, "Location": url(c.relative_path), "Rating": 100},
        "4": {"Track ID": 4, "Name": d.title, "Location": url(d.relative_path)},
        "5": {"Track ID": 5, "Name": moved.title, "Artist": moved.artist, "Album": moved.album,
              "Total Time": int((moved.duration or 0) * 1000) + 900,
              "Location": url("Old Folder/elsewhere.mp3"), "Play Count": 2},
        "6": {"Track ID": 6, "Name": "Not Here", "Artist": "Nobody",
              "Location": url("Nobody/Not Here.mp3"), "Play Count": 9},
        "7": {"Track ID": 7, "Name": "Stream", "Play Count": 1},
    }  # fmt: skip
    data = {
        "Major Version": 1,
        "Minor Version": 1,
        "Application Version": "3.5",
        "Music Folder": "file://localhost/D:/Music/",
        "Tracks": tracks,
        "Playlists": [
            {"Name": "Library", "Master": True, "Playlist ID": 100,
             "Playlist Items": [{"Track ID": 1}]},
            {"Name": "Folder", "Folder": True, "Playlist ID": 101},
            {"Name": "Road Trip", "Playlist ID": 102, "Playlist Persistent ID": "ABCDEF",
             "Playlist Items": [{"Track ID": 3}, {"Track ID": 6}, {"Track ID": 1}, {"Track ID": 5},
                                {"Track ID": 3}]},
        ],
    }  # fmt: skip
    ids = {"a": a.id, "b": b.id, "c": c.id, "d": d.id, "moved": moved.id, "root": a.library_root_id}
    return plistlib.dumps(data), ids


async def step(
    authed: AsyncClient, db: AsyncSession, path: str, body: Any = None
) -> dict[str, Any]:
    r = await authed.post(path, json=body)
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    return (await authed.get(f"/api/imports/{r.json()['id']}")).json()


async def run_import(
    authed: AsyncClient,
    db: AsyncSession,
    xml: bytes,
    *,
    policy: str = "musicbee",
    accept: bool = True,
) -> dict[str, Any]:
    r = await authed.post(
        "/api/imports/musicbee", content=xml, headers={"Content-Type": "application/xml"}
    )
    assert r.status_code == 201, r.text
    run = r.json()
    await run_queued(db)
    run = (await authed.get(f"/api/imports/{run['id']}")).json()
    assert run["status"] == "analysed", run
    prefixes = run["analysis"]["prefixes"]
    mappings = [{"prefix": p["prefix"], "root_id": p["suggested_root_id"]} for p in prefixes]
    run = await step(authed, db, f"/api/imports/{run['id']}/match", {"mappings": mappings})
    accept_ids = [f["id"] for f in run["match"]["fuzzy"]] if accept else []
    body = {"policy": policy, "accept_fuzzy": accept_ids}
    return await step(authed, db, f"/api/imports/{run['id']}/plan", body)


async def approve_all(authed: AsyncClient, db: AsyncSession, plan_ids: list[int]) -> int:
    applied = 0
    for pid in plan_ids:
        assert (await authed.post(f"/api/plans/{pid}/approve")).status_code == 202
        await run_queued(db)
        plan = await db.get(ChangePlan, pid)
        assert plan is not None and plan.status == "applied", plan and plan.result
        applied += plan.result["applied"]
    return applied


async def values(db: AsyncSession, track_id: int) -> dict[str, Any]:
    db.expire_all()
    pm = (
        await db.execute(select(PersonalMetadata).where(PersonalMetadata.track_id == track_id))
    ).scalar_one_or_none()
    return (
        {f: getattr(pm, f) for f in ("rating", "loved", "play_count", "skip_count", "last_played")}
        if pm
        else {}
    )


def test_parsing_and_prefixes() -> None:
    assert musicbee.location_path("file://localhost/D:/My%20Music/a.mp3") == "D:\\My Music\\a.mp3"
    assert musicbee.location_path("file://nas/share/x/a.flac") == "\\\\nas\\share\\x\\a.flac"
    paths = [
        "D:\\Music\\A\\1.mp3",
        "D:\\Music\\B\\C\\2.mp3",
        "E:\\Other\\3.mp3",
        "e:\\other\\4.mp3",
    ]
    assert musicbee.common_prefixes(paths) == [("D:\\Music", 2), ("E:\\Other", 2)]
    assert musicbee.common_prefixes(["D:\\a.mp3", "D:\\b.mp3"]) == [("D:\\", 2)]
    # A prefix inside the library folder keeps the whole path below it; one above may drop more.
    tails = musicbee._tails  # pyright: ignore[reportPrivateUsage]
    path = "D:\\M\\lib\\A\\1.mp3"
    every = ["d:/m/lib/a/1.mp3", "m/lib/a/1.mp3", "lib/a/1.mp3", "a/1.mp3", "1.mp3"]
    assert tails(path, "D:\\M\\lib\\A") == every
    assert tails(path, "D:\\M") == every[:3]
    assert tails(path, "D:\\M", extra=2) == every


async def test_import_dry_run_apply_and_rerun(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], imports_dir: Path
) -> None:
    xml, t = library_xml(scanned)
    run = await run_import(authed, db, xml)
    analysis = run["analysis"]
    assert analysis["tracks"] == 7 and analysis["playlists"] == 1
    assert analysis["without_location"] == 1
    root_id = t["root"]
    assert analysis["prefixes"] == [
        {"prefix": "D:\\Music\\lib", "count": 6, "suggested_root_id": root_id}
    ]
    m = run["match"]
    assert (m["matched_count"], m["fuzzy_count"], m["unmatched_count"]) == (4, 1, 2)
    assert m["fuzzy"][0]["track_id"] == t["moved"]
    # Mapping the music folder above the library folder matches the same tracks.
    above = await step(
        authed,
        db,
        f"/api/imports/{run['id']}/match",
        {"mappings": [{"prefix": r"D:\Music", "root_id": root_id}]},
    )
    assert above["match"]["matched_count"] == 4
    run = await step(
        authed,
        db,
        f"/api/imports/{run['id']}/plan",
        {"accept_fuzzy": [f["id"] for f in above["match"]["fuzzy"]]},
    )
    assert {u["title"] for u in m["unmatched"]} == {"Not Here", "Stream"}

    # Dry run: nothing has changed yet.
    plan = run["plan"]
    assert await values(db, t["a"]) == {}
    assert plan["tracks"] == 5
    # a: rating, loved, plays, skips, last played; b: plays (computed rating ignored);
    # c: rating; d: nothing; moved: plays.
    assert plan["changes"] == 4
    assert plan["by_field"] == {
        "rating": 2, "loved": 1, "play_count": 3, "skip_count": 1, "last_played": 1,
    }  # fmt: skip
    assert plan["conflicts"] == 0 and plan["dates_added"] == 1
    assert plan["playlists"] == [
        {"name": "Road Trip", "tracks": 5, "matched": 4, "action": "create"}
    ]

    # Dry-run numbers match the applied result.
    assert await approve_all(authed, db, plan["plan_ids"]) == plan["changes"]
    assert await values(db, t["a"]) == {
        "rating": 90, "loved": True, "play_count": 7, "skip_count": 1,
        "last_played": PLAYED.replace(tzinfo=UTC),
    }  # fmt: skip
    assert (await values(db, t["b"]))["rating"] is None
    assert (await values(db, t["moved"]))["play_count"] == 2

    run = await step(authed, db, f"/api/imports/{run['id']}/finish")
    assert run["finish"] == {"dates_added": 1, "playlists": {"created": 1}}
    db.expire_all()
    a = await db.get(Track, t["a"])
    assert a is not None and a.created_at == ADDED.replace(tzinfo=UTC)
    pl = (await db.execute(select(Playlist))).scalar_one()
    assert pl.name == "Road Trip" and pl.source == "musicbee:ABCDEF"
    order = (
        await db.execute(
            select(PlaylistEntry.track_id)
            .where(PlaylistEntry.playlist_id == pl.id)
            .order_by(PlaylistEntry.position)
        )
    ).scalars()
    assert list(order) == [t["c"], t["a"], t["moved"], t["c"]]

    # Re-running the same import is a no-op.
    again = await run_import(authed, db, xml)
    assert again["plan"]["changes"] == 0 and again["plan"]["plan_ids"] == []
    assert again["plan"]["dates_added"] == 0
    assert again["plan"]["playlists"][0]["action"] == "unchanged"
    again = await step(authed, db, f"/api/imports/{again['id']}/finish")
    assert again["finish"] == {"dates_added": 0, "playlists": {"unchanged": 1}}
    assert (await db.execute(select(Playlist))).scalars().all() == [pl]

    # Deleting an import removes its upload.
    assert len(list(imports_dir.iterdir())) == 2
    assert (await authed.delete(f"/api/imports/{again['id']}")).status_code == 204
    assert len(list(imports_dir.iterdir())) == 1


async def test_policies_and_name_clash(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    xml, t = library_xml(scanned)
    owner = (await db.execute(select(User))).scalar_one()
    newer = datetime(2025, 1, 1, tzinfo=UTC)
    db.add(PersonalMetadata(user_id=owner.id, track_id=t["a"], rating=40, play_count=10,
                            last_played=newer))  # fmt: skip
    db.add(PersonalMetadata(user_id=owner.id, track_id=t["c"], rating=None, play_count=1))
    db.add(Playlist(user_id=owner.id, name="Road Trip"))
    await db.commit()

    keep = await run_import(authed, db, xml, policy="krill", accept=False)
    p = keep["plan"]
    assert p["tracks"] == 4  # the fuzzy match was not confirmed
    assert p["conflicts"] == 3  # a: rating, plays, last played differ
    # a keeps its values but gains loved and skips; b gains plays; c gains a rating.
    assert p["by_field"] == {"loved": 1, "skip_count": 1, "play_count": 1, "rating": 1}
    assert p["dates_added"] == 0

    merge = await run_import(authed, db, xml, policy="merge", accept=False)
    items = {
        i.track_id: i.changes
        for i in (
            await db.execute(
                select(musicbee.plans.ChangePlanItem).where(
                    musicbee.plans.ChangePlanItem.plan_id == merge["plan"]["plan_ids"][0]
                )
            )
        ).scalars()
    }
    # Higher play count and the latest play stay Krill's; MusicBee's rating is taken.
    assert "play_count" not in items[t["a"]] and "last_played" not in items[t["a"]]
    assert items[t["a"]]["rating"] == {"old": ["40"], "new": ["90"]}
    assert items[t["c"]]["rating"]["new"] == ["100"]

    run = await step(authed, db, f"/api/imports/{merge['id']}/finish")
    assert run["finish"]["playlists"] == {"created": 1}
    names = sorted((await db.execute(select(Playlist.name))).scalars())
    assert names == ["Road Trip", "Road Trip (2)"]


async def test_rejects_bad_files(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    bomb = (
        b'<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY a "aaaaaaaaaa">'
        b'<!ENTITY b "&a;&a;&a;&a;&a;">]><plist version="1.0"><dict><key>Tracks</key>'
        b"<dict><key>x</key><string>&b;</string></dict></dict></plist>"
    )
    for content in (b"not xml", bomb):
        r = await authed.post("/api/imports/musicbee", content=content)
        assert r.status_code == 201
        await run_queued(db)
        run = (await authed.get(f"/api/imports/{r.json()['id']}")).json()
        assert run["status"] == "failed"
        assert "not a MusicBee" in run["error"]
    r = await authed.post("/api/imports/musicbee", content=b"")
    assert r.status_code == 422
    # Steps out of order are refused.
    assert (await authed.post(f"/api/imports/{run['id']}/plan", json={})).status_code == 409
    assert (await authed.get("/api/imports/999999")).status_code == 404
