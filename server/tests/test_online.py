"""Lyrics, biographies and similar artists looked up online (PROJECT.md decisions 237 and 238)."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import musicbrainz, online
from app.library.models import Artist, Track
from tests.conftest import pick

Answer = Callable[[httpx.Request], httpx.Response]


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> tuple[list[httpx.Request], dict[str, Answer]]:
    """The requests made, and the pretend services by host."""
    requests: list[httpx.Request] = []
    hosts: dict[str, Answer] = {}

    def answer(r: httpx.Request) -> httpx.Response:
        requests.append(r)
        return hosts[r.url.host](r)

    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(answer))
    monkeypatch.setattr(online, "_wait_until", {})
    return requests, hosts


async def _turn_on(authed: AsyncClient, **settings: bool) -> None:
    assert (await authed.put("/api/library/settings", json=settings)).status_code == 200


async def test_lyrics_only_when_on_and_asked_once(
    authed: AsyncClient,
    scanned: dict[str, Track],
    asked: tuple[list[httpx.Request], dict[str, Answer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests, hosts = asked
    t = pick(scanned, "flac")
    found: dict[str, Any] = {
        "instrumental": False,
        "plainLyrics": "La la",
        "syncedLyrics": "[00:01.00]La la",
    }
    hosts["lrclib.net"] = lambda _: httpx.Response(200, json=found)
    url = f"/api/tracks/{t.id}/lyrics"
    assert (await authed.get(url)).status_code == 404
    assert requests == []  # off until the owner turns it on

    await _turn_on(authed, online_lyrics=True)
    want = {"synced": [{"time_ms": 1000, "text": "La la"}], "plain": "La la", "source": "online"}
    assert (await authed.get(url)).json() == want
    assert (await authed.get(url)).json() == want
    assert len(requests) == 1
    assert requests[0].url.params["track_name"] == t.title
    assert requests[0].url.params["artist_name"] == t.artist

    # The file's own lyrics are never looked up.
    own = next(t for t in scanned.values() if "lyrics" in (t.tags or {}))
    assert (await authed.get(f"/api/tracks/{own.id}/lyrics")).json()["source"] == "embedded"
    assert len(requests) == 1

    # An old answer is asked for again, and kept when the service fails.
    monkeypatch.setattr(online, "FOUND", timedelta(0))
    hosts["lrclib.net"] = lambda _: httpx.Response(429, headers={"retry-after": "30"})
    assert (await authed.get(url)).json() == want
    assert (await authed.get(url)).json() == want
    assert len(requests) == 2  # it said to wait


async def test_no_lyrics_is_remembered(
    authed: AsyncClient,
    scanned: dict[str, Track],
    asked: tuple[list[httpx.Request], dict[str, Answer]],
) -> None:
    requests, hosts = asked
    await _turn_on(authed, online_lyrics=True)
    hosts["lrclib.net"] = lambda _: httpx.Response(404, json={"name": "TrackNotFound"})
    url = f"/api/tracks/{pick(scanned, 'flac').id}/lyrics"
    for _ in range(2):
        assert (await authed.get(url)).status_code == 404
    assert len(requests) == 1


async def test_artist_about(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    asked: tuple[list[httpx.Request], dict[str, Answer]],
) -> None:
    requests, hosts = asked
    artists = list(
        (
            await db.execute(select(Artist).where(Artist.name_key.not_in(online.NOT_ARTISTS)))
        ).scalars()
    )
    me, other = artists[0], artists[1]

    def wikidata(r: httpx.Request) -> httpx.Response:
        if r.url.params["action"] == "wbgetentities":
            assert r.url.params["ids"] == "Q2"
            links = {"enwiki": {"title": "The Article"}}
            return httpx.Response(200, json={"entities": {"Q2": {"sitelinks": links}}})
        pages = {
            "1": {"title": "Q1", "index": 1, "entityterms": {"label": ["Somebody Else"]}},
            "2": {"title": "Q2", "index": 2, "entityterms": {"label": [me.name.upper()]}},
        }
        return httpx.Response(200, json={"query": {"pages": pages}})

    def deezer(r: httpx.Request) -> httpx.Response:
        if r.url.path == "/search/artist":
            return httpx.Response(200, json={"data": [{"id": 7, "name": me.name}]})
        assert r.url.path == "/artist/7/related"
        return httpx.Response(200, json={"data": [{"name": "Not Here"}, {"name": other.name}]})

    page = {"extract": "They make music.", "fullurl": "https://en.wikipedia.org/wiki/The_Article"}
    hosts["www.wikidata.org"] = wikidata
    hosts["en.wikipedia.org"] = lambda _: httpx.Response(200, json={"query": {"pages": [page]}})
    hosts["api.deezer.com"] = deezer
    url = f"/api/artists/{me.id}/about"
    assert (await authed.get(url)).json() == {"biography": None, "similar": []}
    assert requests == []

    await _turn_on(authed, online_artists=True)
    want = {
        "biography": {"text": "They make music.", "url": page["fullurl"]},
        "similar": [
            {"name": other.name, "artist_id": other.id},
            {"name": "Not Here", "artist_id": None},
        ],
    }
    assert (await authed.get(url)).json() == want
    n = len(requests)
    assert (await authed.get(url)).json() == want
    assert len(requests) == n
    assert (await authed.get("/api/artists/999999/about")).status_code == 404
