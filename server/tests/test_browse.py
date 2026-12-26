import io
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.jobs import queue
from app.jobs.context import JobContext
from app.library import art, folders, grouping
from app.library import jobs as library_jobs
from app.library.models import LibraryRoot, Track


@pytest.fixture
async def scanned(
    db: AsyncSession,
    root: LibraryRoot,
    music: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Path:
    monkeypatch.setattr(art, "cache_dir", lambda: tmp_path / "art-cache")
    # A folder image for one album, which must win over its embedded art.
    Image.new("RGB", (600, 400), "#123456").save(music / "Test Tones/2019 - Signal Path/cover.jpg")
    job = await queue.enqueue(db, "scan", {"full": True})
    await db.commit()
    await library_jobs.scan(JobContext(job.id, job.payload))
    return music


async def all_pages(client: AsyncClient, url: str, **params: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor = None
    while True:
        p = dict(params) | ({"cursor": cursor} if cursor else {})
        r = await client.get(url, params=p)
        assert r.status_code == 200, r.text
        body = r.json()
        assert len(body["items"]) <= params.get("limit", 100)
        items += body["items"]
        cursor = body["next_cursor"]
        if cursor is None:
            return items


@pytest.mark.parametrize("sort", ["title", "artist", "year", "recent"])
async def test_album_paging_covers_everything_once(
    authed: AsyncClient, scanned: Path, sort: str
) -> None:
    every = await all_pages(authed, "/api/albums", sort=sort, limit=500)
    paged = await all_pages(authed, "/api/albums", sort=sort, limit=2)
    assert [a["id"] for a in paged] == [a["id"] for a in every]
    assert len({a["id"] for a in paged}) == len(paged) > 5
    if sort == "title":
        titles = [a["title"].casefold() for a in paged]
        assert titles == sorted(titles)


async def test_track_and_artist_paging(authed: AsyncClient, scanned: Path) -> None:
    tracks = await all_pages(authed, "/api/tracks", sort="title", limit=7)
    assert len(tracks) == len({t["id"] for t in tracks}) == 37
    assert all("relative_path" not in t for t in tracks)

    artists = await all_pages(authed, "/api/artists", limit=3)
    names = [a["name"] for a in artists]
    assert "Alpha Oscillator" in names and "Various Artists" in names
    alpha = next(a for a in artists if a["name"] == "Alpha Oscillator")
    assert alpha["track_count"] == 3 and alpha["album_count"] == 0

    detail = (await authed.get(f"/api/artists/{alpha['id']}")).json()
    assert [a["title"] for a in detail["appears_on"]] == ["Various Tones Vol. 1"]


async def test_album_and_track_detail(authed: AsyncClient, scanned: Path) -> None:
    albums = await all_pages(authed, "/api/albums", limit=500)
    two_sides = next(a for a in albums if a["title"] == "Two Sides")
    detail = (await authed.get(f"/api/albums/{two_sides['id']}")).json()
    order = [(t["disc_no"], t["track_no"]) for t in detail["tracks"]]
    assert order == [(1, 1), (1, 2), (1, 3), (2, 1), (2, 2), (2, 3)]
    assert detail["genre"] == "Classical"
    # Album tracks are full table rows with the caller's ratings and stats.
    first = detail["tracks"][0]
    assert (first["rating"], first["loved"], first["play_count"]) == (None, False, 0)
    assert first["folder_id"] and first["file_size"] > 0
    r = await authed.put(f"/api/tracks/{first['id']}/personal", json={"loved": True, "rating": 80})
    assert r.status_code == 200, r.text
    first = (await authed.get(f"/api/albums/{two_sides['id']}")).json()["tracks"][0]
    assert (first["rating"], first["loved"]) == (80, True)

    track = (await authed.get(f"/api/tracks/{detail['tracks'][0]['id']}")).json()
    assert track["title"] == "Overture"
    assert track["tags"]["krill_test_custom"] == ["custom value"]
    assert track["relative_path"].endswith("1-01 Overture.m4a")


async def test_folder_browsing(authed: AsyncClient, scanned: Path) -> None:
    top = (await authed.get("/api/folders")).json()
    assert [f["name"] for f in top["folders"]] == ["Test"]
    root = (
        await authed.get("/api/folders", params={"folder_id": top["folders"][0]["folder_id"]})
    ).json()
    names = [f["name"] for f in root["folders"]]
    assert names[:3] == ["Compilations", "Duplicates", "Edge Case Ensemble"]
    tones = next(f for f in root["folders"] if f["name"] == "Test Tones")
    inner = (await authed.get("/api/folders", params={"folder_id": tones["folder_id"]})).json()
    album_dir = inner["folders"][0]
    listing = (
        await authed.get("/api/folders", params={"folder_id": album_dir["folder_id"]})
    ).json()
    assert len(listing["tracks"]) == 6 and listing["folders"] == []
    assert listing["parent_id"] == tones["folder_id"]


@pytest.mark.parametrize(
    ("url", "params"),
    [
        ("/api/folders", {"folder_id": "Test Tones"}),
        ("/api/folders", {"folder_id": folders.sign("1:../..", kind="mount")}),  # wrong kind
        ("/api/folders", {"folder_id": folders.sign("999:", kind="index")}),  # no such root
        ("/api/tracks/..%2F..%2Fetc%2Fpasswd", {}),
        ("/api/albums/%2Fmusic%2Fx", {}),
        ("/api/art/tracks/C:%5Cmusic", {}),
        ("/api/albums", {"cursor": "/music/x"}),
    ],
)
async def test_paths_are_rejected(
    authed: AsyncClient, scanned: Path, url: str, params: dict[str, str]
) -> None:
    r = await authed.get(url, params=params)
    assert r.status_code in (404, 422), r.text


async def test_cover_art(authed: AsyncClient, scanned: Path) -> None:
    albums = {a["title"]: a for a in await all_pages(authed, "/api/albums", limit=500)}

    # Folder image wins over embedded art (embedded covers are 64 px solid colours).
    r = await authed.get(f"/api/art/albums/{albums['Signal Path']['id']}", params={"size": 96})
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    img = Image.open(io.BytesIO(r.content))
    assert img.size == (96, 64)
    assert img.getpixel((48, 32)) == pytest.approx((0x12, 0x34, 0x56), abs=6)
    again = await authed.get(
        f"/api/art/albums/{albums['Signal Path']['id']}",
        params={"size": 96},
        headers={"If-None-Match": r.headers["etag"]},
    )
    assert again.status_code == 304

    # Embedded art.
    r = await authed.get(f"/api/art/albums/{albums['Night Shift']['id']}", params={"size": 512})
    assert r.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(r.content)).size == (64, 64)  # never upscaled

    # No art anywhere: placeholder.
    r = await authed.get(f"/api/art/albums/{albums['Questions? Answers: All*']['id']}")
    assert r.headers["content-type"].startswith("image/svg+xml")
    assert r.headers["x-krill-placeholder"] == "1"

    assert (await authed.get("/api/art/albums/1", params={"size": 300})).status_code == 422
    assert (await authed.get("/api/art/tracks/99999")).headers["x-krill-placeholder"] == "1"


async def query_pages(client: AsyncClient, url: str, body: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cursor = None
    while True:
        r = await client.post(url, json=body | {"cursor": cursor})
        assert r.status_code == 200, r.text
        items += r.json()["items"]
        cursor = r.json()["next_cursor"]
        if cursor is None:
            return items


@pytest.mark.parametrize(
    "sort", ["title", "album_artist", "year", "track_count", "duration", "added", "genre", "format"]
)
async def test_album_query_sorts_and_pages(authed: AsyncClient, scanned: Path, sort: str) -> None:
    every = await query_pages(authed, "/api/albums/query", {"sort": sort, "limit": 500})
    paged = await query_pages(authed, "/api/albums/query", {"sort": sort, "limit": 2, "desc": True})
    # Descending reverses the key and the id tiebreak, so it is the exact reverse.
    assert [a["id"] for a in paged] == [a["id"] for a in reversed(every)]
    assert len({a["id"] for a in paged}) == len(paged) == len(every) > 5
    if sort == "track_count":
        counts = [a["track_count"] for a in paged]
        assert counts == sorted(counts, reverse=True)


async def test_album_query_filters_by_any_track_field(authed: AsyncClient, scanned: Path) -> None:
    body = {"filter": {"op": "and", "rules": [{"field": "format", "op": "eq", "value": "ogg"}]}}
    albums = await query_pages(authed, "/api/albums/query", body)
    assert {a["title"] for a in albums} >= {"Various Tones Vol. 1"}
    assert all(a["format"] for a in albums)
    comp = next(a for a in albums if a["title"] == "Various Tones Vol. 1")
    assert comp["format"] == "OGG" and comp["album_artist"] == "Various Artists"

    r = await authed.post(
        "/api/albums/query", json={"filter": {"rules": [{"field": "nope", "op": "eq", "value": 1}]}}
    )
    assert r.status_code == 422


async def test_album_rating(authed: AsyncClient, scanned: Path, db: AsyncSession) -> None:
    async def albums(**rule: Any) -> dict[str, dict[str, Any]]:
        body = {"filter": {"rules": [rule]}} if rule else {}
        return {a["title"]: a for a in await query_pages(authed, "/api/albums/query", body)}

    album = (await albums())["Two Sides"]
    url = f"/api/albums/{album['id']}/rating"
    assert album["rating"] is None
    assert (await authed.put(url, json={"rating": 80})).status_code == 200
    detail = (await authed.get(f"/api/albums/{album['id']}")).json()
    assert detail["rating"] == 80
    # Its own rating: the tracks keep theirs, and no file is written.
    assert {t["rating"] for t in detail["tracks"]} == {None}
    assert (await authed.get("/api/history")).json()["items"] == []
    rated = await albums(field="album_rating", op="gte", value=70)
    assert {t: a["rating"] for t, a in rated.items()} == {"Two Sides": 80}
    assert "Two Sides" not in await albums(field="album_rating", op="empty")

    # A tag edit moves the tracks, one by one, to another album row: the rating goes with them.
    ids = [t["id"] for t in detail["tracks"]]
    for tid in ids:
        track = await db.get(Track, tid)
        assert track is not None
        track.album = "Both Sides"
        await grouping.regroup(db, [tid])
    await db.commit()
    now = await albums()
    assert "Two Sides" not in now and now["Both Sides"]["rating"] == 80
    # A track that joins another album takes that album's rating, here none.
    track = await db.get(Track, ids[0])
    assert track is not None
    track.album, track.album_artist = "Signal Path", now["Signal Path"]["album_artist"]
    await grouping.regroup(db, [ids[0]])
    await db.commit()
    before, now = now, await albums()
    assert now["Signal Path"]["track_count"] == before["Signal Path"]["track_count"] + 1
    assert now["Signal Path"]["rating"] is None and now["Both Sides"]["rating"] == 80

    url = f"/api/albums/{now['Both Sides']['id']}/rating"
    assert (await authed.put(url, json={"rating": None})).status_code == 200
    assert await albums(field="album_rating", op="not_empty") == {}
    assert (await authed.put(url, json={"rating": 85})).status_code == 422
    assert (await authed.put("/api/albums/999999/rating", json={"rating": 50})).status_code == 404


async def test_album_tags(authed: AsyncClient, scanned: Path) -> None:
    album = (await query_pages(authed, "/api/albums/query", {"sort": "title"}))[0]
    r = await authed.get(f"/api/albums/{album['id']}/tags")
    assert r.status_code == 200
    rows = r.json()
    assert len(rows) == album["track_count"]
    assert all(row["tags"]["album"] for row in rows)
    assert (await authed.get("/api/albums/999999/tags")).status_code == 404


async def test_artist_query(authed: AsyncClient, scanned: Path) -> None:
    every = await query_pages(authed, "/api/artists/query", {"sort": "track_count", "desc": True})
    counts = [a["track_count"] for a in every]
    assert counts == sorted(counts, reverse=True)
    body = {
        "filter": {"rules": [{"field": "album", "op": "eq", "value": "Two Sides"}]},
        "sort": "name",
    }
    names = {a["name"] for a in await query_pages(authed, "/api/artists/query", body)}
    assert "Orchestra of Tones" in names and len(names) < len(every)


async def test_artist_picture_is_one_of_their_albums_with_art(
    authed: AsyncClient, scanned: Path
) -> None:
    artists = await query_pages(authed, "/api/artists/query", {"sort": "name"})
    with_art = [a for a in artists if a["art_album_id"] is not None]
    assert with_art, "the test library has albums with cover art"
    for a in with_art:
        album = (await authed.get(f"/api/albums/{a['art_album_id']}")).json()
        assert album["album_artist_id"] == a["id"] and album["has_art"]
    # An artist with no albums of their own has no picture.
    assert all(a["art_album_id"] is None for a in artists if a["album_count"] == 0)
