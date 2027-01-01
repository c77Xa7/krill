"""Playlists (T5.1, T5.2), their folders and pictures (decision 177), M3U files (T5.4)."""

import base64
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import Album, PersonalMetadata, PlaylistFolder, Track
from app.models import User
from tests.test_pictures import png


async def ids_in(authed: AsyncClient, pid: int) -> list[int]:
    r = await authed.get(f"/api/playlists/{pid}/tracks", params={"limit": 500})
    assert r.status_code == 200, r.text
    return [row["track"]["id"] for row in r.json()["items"]]


async def entries(authed: AsyncClient, pid: int) -> list[dict[str, Any]]:
    return (await authed.get(f"/api/playlists/{pid}/tracks")).json()["items"]


def sorted_ids(scanned: dict[str, Track], n: int) -> list[int]:
    return [t.id for _, t in sorted(scanned.items())][:n]


async def test_manual_playlist_operations(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    a, b, c, d = sorted_ids(scanned, 4)
    r = await authed.post("/api/playlists", json={"name": "  Road   trip ", "track_ids": [a, b]})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["name"] == "Road trip" and p["kind"] == "manual" and p["track_count"] == 2
    pid = p["id"]
    assert (await authed.post("/api/playlists", json={"name": "road TRIP"})).status_code == 409

    # Add (duplicates allowed), insert at an index, remove, reorder.
    r = await authed.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [c, a]})
    assert r.json()["track_count"] == 4
    await authed.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [d], "at": 1})
    assert await ids_in(authed, pid) == [a, d, b, c, a]
    rows = await entries(authed, pid)
    assert [r["position"] for r in rows] == [0, 1, 2, 3, 4]

    # Move the second "a" and "d" to the front (kept in their current order).
    r = await authed.post(
        f"/api/playlists/{pid}/tracks/move",
        json={"entry_ids": [rows[4]["entry_id"], rows[1]["entry_id"]], "to": 0},
    )
    assert r.status_code == 200, r.text
    assert await ids_in(authed, pid) == [d, a, a, b, c]
    # Stable: reading again gives the same order and entry ids.
    assert [e["entry_id"] for e in await entries(authed, pid)] == [
        e["entry_id"] for e in await entries(authed, pid)
    ]
    first_a = (await entries(authed, pid))[1]["entry_id"]
    r = await authed.post(f"/api/playlists/{pid}/tracks/remove", json={"entry_ids": [first_a]})
    assert r.json()["track_count"] == 4
    assert await ids_in(authed, pid) == [d, a, b, c]
    # Move to the end.
    last = (await entries(authed, pid))[0]["entry_id"]
    await authed.post(f"/api/playlists/{pid}/tracks/move", json={"entry_ids": [last], "to": 99})
    assert await ids_in(authed, pid) == [a, b, c, d]

    r = await authed.patch(f"/api/playlists/{pid}", json={"name": "Renamed"})
    assert r.json()["name"] == "Renamed"
    assert (
        await authed.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [999999]})
    ).status_code == 404
    bad_move = await authed.post(
        f"/api/playlists/{pid}/tracks/move", json={"entry_ids": [999999], "to": 0}
    )
    assert bad_move.status_code == 404
    assert [p["name"] for p in (await authed.get("/api/playlists")).json()] == ["Renamed"]
    assert (await authed.delete(f"/api/playlists/{pid}")).status_code == 204
    assert (await authed.get(f"/api/playlists/{pid}")).status_code == 404


async def test_order_check_and_covers(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    a, b, c, d = sorted_ids(scanned, 4)
    r = await authed.post("/api/playlists", json={"name": "Mix", "track_ids": [a, b, c, a]})
    pid = r.json()["id"]
    url = f"/api/playlists/{pid}/tracks"

    r = await authed.post(f"{url}/check", json={"track_ids": [d, a, a, b]})
    assert r.json() == {"track_ids": [a, b]}

    # The whole order at once. A track whose file is missing is not listed, so it is not named:
    # it stays behind the one it followed.
    e = [row["entry_id"] for row in await entries(authed, pid)]
    gone = await db.get(Track, b)
    assert gone is not None
    gone.status = "missing"
    await db.commit()
    r = await authed.post(f"{url}/order", json={"entry_ids": [e[3], e[2], e[0]]})
    assert r.status_code == 200, r.text
    gone.status = "present"
    await db.commit()
    assert [row["entry_id"] for row in await entries(authed, pid)] == [e[3], e[2], e[0], e[1]]
    for bad in ([999999], [e[0], e[0]]):
        assert (await authed.post(f"{url}/order", json={"entry_ids": bad})).status_code == 404

    # Covers: the first albums that have one, in the playlist's order, at most four.
    ids = [t.id for t in scanned.values()]
    r = await authed.post("/api/playlists", json={"name": "All", "track_ids": ids})
    covers = r.json()["cover_album_ids"]
    albums: list[int | None] = []
    for row in await db.execute(
        select(Track.id, Track.album_id, Album.art_folder_image, Album.art_track_id).join(
            Album, Album.id == Track.album_id
        )
    ):
        if row[2] or row[3]:
            albums.append(row[1])
    assert 0 < len(covers) <= 4 and len(set(covers)) == len(covers) and set(covers) <= set(albums)
    smart = await authed.post("/api/playlists", json={"name": "Smart", "kind": "smart"})
    assert 0 < len(smart.json()["cover_album_ids"]) <= 4


async def test_a_playlists_own_picture(authed: AsyncClient) -> None:
    p = (await authed.post("/api/playlists", json={"name": "Mix"})).json()
    url = f"/api/playlists/{p['id']}/picture"
    assert p["has_picture"] is False and (await authed.get(url)).status_code == 404
    bad = await authed.put(url, json={"image_base64": "bm90IGFuIGltYWdl"})
    assert bad.status_code == 422
    data = base64.b64encode(png()).decode()
    assert (await authed.put(url, json={"image_base64": data})).status_code == 204
    r = await authed.get(url)
    assert r.content == png() and r.headers["content-type"] == "image/png"
    # It is the playlist's, whatever its name.
    r = await authed.patch(f"/api/playlists/{p['id']}", json={"name": "Renamed"})
    assert r.json()["has_picture"] is True
    assert (await authed.delete(url)).status_code == 204
    assert (await authed.get("/api/playlists")).json()[0]["has_picture"] is False
    r = await authed.put("/api/playlists/999/picture", json={"image_base64": data})
    assert r.status_code == 404


async def test_folders(authed: AsyncClient, db: AsyncSession) -> None:
    r = await authed.post("/api/playlist-folders", json={"name": " Late  night "})
    assert r.status_code == 201 and r.json()["name"] == "Late night"
    fid = r.json()["id"]
    again = await authed.post("/api/playlist-folders", json={"name": "late NIGHT"})
    assert again.status_code == 409
    p = (await authed.post("/api/playlists", json={"name": "In", "folder_id": fid})).json()
    assert p["folder_id"] == fid
    q = (await authed.post("/api/playlists", json={"name": "Out"})).json()
    assert q["folder_id"] is None
    # Moving it is not an edit: "recently edited" stays as it was.
    moved = (await authed.patch(f"/api/playlists/{q['id']}", json={"folder_id": fid})).json()
    assert moved["folder_id"] == fid and moved["updated_at"] == q["updated_at"]
    out = (await authed.patch(f"/api/playlists/{q['id']}", json={"folder_id": 0})).json()
    assert out["folder_id"] is None
    none = await authed.patch(f"/api/playlists/{q['id']}", json={"folder_id": 999})
    assert none.status_code == 404

    r = await authed.patch(f"/api/playlist-folders/{fid}", json={"name": "Morning"})
    assert r.json() == {"id": fid, "name": "Morning"}
    other = User(username="other", password_hash="x")
    db.add(other)
    await db.flush()
    theirs = PlaylistFolder(user_id=other.id, name="Theirs")
    db.add(theirs)
    await db.commit()
    assert (await authed.get("/api/playlist-folders")).json() == [{"id": fid, "name": "Morning"}]
    assert (await authed.delete(f"/api/playlist-folders/{theirs.id}")).status_code == 404
    # Its playlists stay.
    assert (await authed.delete(f"/api/playlist-folders/{fid}")).status_code == 204
    assert {x["name"]: x["folder_id"] for x in (await authed.get("/api/playlists")).json()} == {
        "In": None,
        "Out": None,
    }


async def test_a_manual_playlist_can_number_its_albums(authed: AsyncClient) -> None:
    p = (await authed.post("/api/playlists", json={"name": "Best of"})).json()
    assert p["ranked"] is False
    url = f"/api/playlists/{p['id']}"
    assert (await authed.patch(url, json={"ranked": True})).json()["ranked"] is True
    # Another change leaves it as it is.
    assert (await authed.patch(url, json={"name": "Best of 2026"})).json()["ranked"] is True
    assert (await authed.patch(url, json={"ranked": False})).json()["ranked"] is False

    smart = {"name": "Smart", "kind": "smart", "query": {"sort": []}}
    s = (await authed.post("/api/playlists", json=smart)).json()
    r = await authed.patch(f"/api/playlists/{s['id']}", json={"ranked": True})
    assert r.status_code == 409


async def test_playlists_are_per_user(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    other = User(username="other", password_hash="x")
    db.add(other)
    await db.commit()
    from app.library.models import Playlist

    db.add(Playlist(user_id=other.id, name="Theirs"))
    await db.commit()
    theirs = (await db.execute(select(Playlist))).scalar_one()
    assert (await authed.get("/api/playlists")).json() == []
    assert (await authed.get(f"/api/playlists/{theirs.id}")).status_code == 404


async def test_smart_playlist_updates_as_data_changes(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    a, b, c = sorted_ids(scanned, 3)
    query = {
        "filter": {"op": "and", "rules": [{"field": "play_count", "op": "gt", "value": 0}]},
        "sort": [{"field": "play_count", "desc": True}],
    }
    r = await authed.post(
        "/api/playlists", json={"name": "Played", "kind": "smart", "query": query, "limit": 2}
    )
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["track_count"] == 0
    owner = (await db.execute(select(User))).scalar_one()
    for tid, plays in ((a, 3), (b, 9), (c, 1)):
        db.add(PersonalMetadata(user_id=owner.id, track_id=tid, play_count=plays))
    await db.commit()
    assert await ids_in(authed, pid) == [b, a]  # sorted, limited to 2
    assert (await authed.get(f"/api/playlists/{pid}")).json()["track_count"] == 2
    r = await authed.patch(f"/api/playlists/{pid}", json={"limit": 0})
    assert r.json()["limit"] is None and r.json()["track_count"] == 3
    rows = await entries(authed, pid)
    assert all(row["entry_id"] is None for row in rows)
    # Smart playlists take rules, not tracks.
    assert (
        await authed.post(f"/api/playlists/{pid}/tracks", json={"track_ids": [a]})
    ).status_code == 409
    bad = {"filter": {"op": "and", "rules": [{"field": "nope", "op": "eq", "value": 1}]}}
    assert (await authed.patch(f"/api/playlists/{pid}", json={"query": bad})).status_code == 422


async def test_random_smart_playlist_is_new_every_day(
    authed: AsyncClient, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    query = {"sort": [{"field": "random"}]}
    r = await authed.post(
        "/api/playlists", json={"name": "Lucky", "kind": "smart", "query": query, "limit": 10}
    )
    assert r.status_code == 201, r.text
    pid, orders = r.json()["id"], []
    for day in ("2027-01-01", "2027-01-02"):
        monkeypatch.setattr("app.library.query.today", lambda day=day: day)
        whole = await ids_in(authed, pid)
        assert len(set(whole)) == 10
        # The same all day, also when it is read in pages.
        pages = [
            row["track"]["id"]
            for at in range(0, 10, 3)
            for row in (
                await authed.get(f"/api/playlists/{pid}/tracks", params={"offset": at, "limit": 3})
            ).json()["items"]
        ]
        assert pages == whole
        orders.append(whole)
    assert orders[0] != orders[1]
    # It is an order, not something to filter on.
    bad = {"filter": {"op": "and", "rules": [{"field": "random", "op": "eq", "value": "x"}]}}
    assert (await authed.patch(f"/api/playlists/{pid}", json={"query": bad})).status_code == 422


async def test_m3u_round_trip_and_unmatched(
    authed: AsyncClient, music: Path, scanned: dict[str, Track]
) -> None:
    ids = sorted_ids(scanned, 5)
    ids = [*ids, ids[0]]  # a duplicate survives the round trip
    pid = (await authed.post("/api/playlists", json={"name": "Mix", "track_ids": ids})).json()["id"]

    r = await authed.get(f"/api/playlists/{pid}/m3u")
    assert r.status_code == 200
    assert 'filename="Mix.m3u8"' in r.headers["content-disposition"]
    text = r.content.decode("utf-8")
    lines = text.splitlines()
    assert lines[0] == "#EXTM3U" and lines[1].startswith("#EXTINF:")
    assert lines[2].startswith("lib/")  # relative to the music folder

    r = await authed.post("/api/playlists/import-m3u", json={"name": "Mix", "content": text})
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["playlist"]["name"] == "Mix (2)" and out["matched"] == len(ids)
    assert await ids_in(authed, out["playlist"]["id"]) == ids

    # Absolute Windows paths from another computer, with a prefix mapped to the library folder.
    win = await authed.get(
        f"/api/playlists/{pid}/m3u", params={"paths": "absolute", "prefix": "D:\\Music"}
    )
    win_text = win.content.decode()
    assert "D:\\Music\\lib\\" in win_text
    root_id = next(iter(scanned.values())).library_root_id
    content = (
        win_text.replace("D:\\Music\\lib\\", "E:\\Elsewhere\\Songs\\")
        + "E:\\Elsewhere\\Songs\\nope.mp3\r\n"
    )
    r = await authed.post(
        "/api/playlists/import-m3u",
        json={
            "name": "Windows",
            "content": content,
            "mappings": [{"prefix": "E:\\Elsewhere\\Songs", "root_id": root_id}],
        },
    )
    out = r.json()
    assert out["matched"] == len(ids)
    assert out["unmatched"] == ["E:\\Elsewhere\\Songs\\nope.mp3"] and out["unmatched_count"] == 1
    assert await ids_in(authed, out["playlist"]["id"]) == ids

    # Without a mapping the path's tail still finds the track; file URLs are understood.
    rel = sorted(scanned)[0]
    url = "file:///C:/Users/me/Music/" + rel.replace(" ", "%20")
    r = await authed.post("/api/playlists/import-m3u", json={"name": "URL", "content": url})
    assert r.json()["matched"] == 1
    empty = await authed.post(
        "/api/playlists/import-m3u", json={"name": "x", "content": "#EXTM3U\n"}
    )
    assert empty.status_code == 422
