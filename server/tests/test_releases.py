"""New releases from Deezer, Apple and MusicBrainz, merged without duplicates (decision 128)."""

from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import musicbrainz, pictures, releases
from app.library.models import Album, Artist
from tests.test_personal import run_queued

TODAY = date.today()
SOON = (TODAY - timedelta(days=5)).isoformat()


def test_window_and_keys() -> None:
    assert releases.window(date(2026, 3, 31)) == (date(2026, 2, 28), date(2026, 4, 30))
    assert releases.window(date(2026, 12, 10)) == (date(2026, 11, 10), date(2027, 1, 10))
    key = releases.release_key
    assert key("The Act", "New One (Deluxe Edition)") == key("the act", "New One - Single")
    assert key("The Act", "New One (Live)") != key("The Act", "New One")
    assert releases._apple_label("℗ 2026 Warp Records") == "Warp Records"  # pyright: ignore[reportPrivateUsage]


class Fake:
    def __init__(self) -> None:
        self.apple_busy = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        url, p = request.url, request.url.params
        if url.host == "api.deezer.com":
            if url.path == "/search/artist":
                return httpx.Response(200, json={"data": [{"id": 1, "name": "the act"}]})
            if url.path == "/artist/1/albums":
                return httpx.Response(200, json={"data": [
                    {"id": 10, "release_date": SOON}, {"id": 11, "release_date": "2001-01-01"},
                ]})  # fmt: skip
            if url.path == "/album/10":
                return httpx.Response(200, json={
                    "title": "New One (Deluxe Edition)", "artist": {"name": "The Act"},
                    "release_date": SOON, "record_type": "album", "label": "Warp",
                    "nb_tracks": 12, "cover_big": "https://cdn-images.dzcdn.net/x.jpg",
                    "link": "https://www.deezer.com/album/10",
                    "genres": {"data": [{"name": "Electro"}]},
                })  # fmt: skip
            return httpx.Response(200, json={"data": []})
        if url.host == "itunes.apple.com":
            if self.apple_busy:
                return httpx.Response(429)
            item = {"artistName": "The Act", "releaseDate": f"{SOON}T08:00:00Z", "trackCount": 3,
                    "primaryGenreName": "Dance", "copyright": "℗ 2026 Warp Records",
                    "artworkUrl100": "https://is1.mzstatic.com/a/100x100bb.jpg"}  # fmt: skip
            return httpx.Response(200, json={"results": [
                {**item, "collectionName": "New One",
                 "collectionViewUrl": "https://music.apple.com/a/1?uo=4"},
                {**item, "collectionName": "Apple Only - EP",
                 "collectionViewUrl": "https://music.apple.com/a/2"},
                {**item, "artistName": "Not Them", "collectionName": "Other",
                 "collectionViewUrl": "x"},
            ]})  # fmt: skip
        if url.host == "musicbrainz.org" and url.path == "/ws/2/release-group":
            q = p["query"]
            assert "firstreleasedate:[" in q
            if 'artist:"The Act"' in q:
                groups = [{"id": "rg1", "title": "New One", "primary-type": "Album",
                           "first-release-date": SOON,
                           "artist-credit": [{"name": "The Act"}]}]  # fmt: skip
            else:
                groups = [
                    {"id": "rg2", "title": "Global Thing", "primary-type": "Album",
                     "first-release-date": (TODAY + timedelta(days=3)).isoformat(),
                     "artist-credit": [{"name": "Someone Else"}],
                     "tags": [{"name": "jazz", "count": 2}]},
                    {"id": "rg3", "title": "Year Only", "first-release-date": str(TODAY.year),
                     "artist-credit": [{"name": "Someone Else"}]},
                ]  # fmt: skip
            return httpx.Response(200, json={"count": len(groups), "release-groups": groups})
        return httpx.Response(404)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Fake:
    f = Fake()
    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(f.handler))
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    monkeypatch.setattr(pictures, "deezer_limiter", musicbrainz.RateLimiter(0))
    monkeypatch.setattr(releases, "apple_limiter", musicbrainz.RateLimiter(0))
    return f


async def refresh(authed: AsyncClient, db: AsyncSession) -> dict[str, Any]:
    r = await authed.post("/api/releases/refresh")
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert jobs[-1].result is not None
    return jobs[-1].result


async def titles(authed: AsyncClient, **params: Any) -> list[str]:
    r = await authed.get("/api/releases", params=params)
    assert r.status_code == 200, r.text
    return [x["title"] for x in r.json()["items"]]


async def test_new_releases(authed: AsyncClient, db: AsyncSession, fake: Fake) -> None:
    artist = Artist(name="The Act", name_key="the act")
    db.add(artist)
    await db.flush()
    db.add(Album(group_key="g", title="Old", album_artist="The Act", album_artist_id=artist.id,
                 track_count=10))  # fmt: skip
    await settings_service.set_value(db, "musicbrainz.enabled", True)
    await settings_service.set_value(db, "musicbrainz.contact", "test@example.com")
    await db.commit()

    out = await refresh(authed, db)
    assert out["releases"] == 3 and out["notes"] == []
    page = (await authed.get("/api/releases", params={"sort": "title", "desc": False})).json()
    assert page["total"] == 3 and page["next_offset"] is None
    one = {x["title"]: x for x in page["items"]}
    new = one["New One (Deluxe Edition)"]
    # One release from all three sources: Deezer's fields first, Apple's link without tracking.
    assert [s["source"] for s in new["sources"]] == ["deezer", "apple", "musicbrainz"]
    assert new["sources"][1]["url"] == "https://music.apple.com/a/1"
    assert (new["label"], new["genre"], new["track_count"], new["release_date"]) == (
        "Warp", "Electro", 12, SOON
    )  # fmt: skip
    assert new["in_library"] and not one["Global Thing"]["in_library"]
    assert one["Apple Only"]["kind"] == "ep" and one["Apple Only"]["label"] == "Warp Records"
    assert one["Global Thing"]["genre"] == "Jazz"

    assert await titles(authed, in_library=True, sort="title", desc=False) == [
        "Apple Only", "New One (Deluxe Edition)"
    ]  # fmt: skip
    assert await titles(authed, kind="ep") == ["Apple Only"]
    assert await titles(authed, source="musicbrainz", genre="jazz") == ["Global Thing"]
    assert await titles(authed, q="warp records") == ["Apple Only"]
    assert await titles(authed, start=TODAY.isoformat()) == ["Global Thing"]
    info = (await authed.get("/api/releases/info")).json()
    assert info["total"] == 3 and info["genres"] == ["Dance", "Electro", "Jazz"]
    assert not info["refreshing"] and info["refreshed_at"]

    # Apple says slow down: what it found before is kept, and the note says why.
    fake.apple_busy = True
    out = await refresh(authed, db)
    assert out["releases"] == 3 and "Apple asked Krill to slow down" in out["notes"][0]
    assert "Apple Only" in await titles(authed)
