"""Find tags for an album: the tag search lists MusicBrainz candidates, and choosing one (or giving
a Bandcamp link) makes a plan, never applied by the server itself. Both services are mocked."""

import html
import json
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import bandcamp, musicbrainz
from app.library.models import Album, Track
from app.library.reader import read_file
from tests.test_bulk import approve, items_of
from tests.test_musicbrainz import CONTACT, RELEASE, FakeMusicBrainz, release_json
from tests.test_personal import run_queued
from tests.test_plans import jpeg

ALBUM_URL = "https://someband.bandcamp.com/album/questions"
COVER_URL = "https://f4.bcbits.com/img/a123_10.jpg"


def album_page(n: int, *, compilation: bool = False) -> str:
    ld = {
        "@type": "MusicAlbum",
        "name": "Questions (BC)",
        "byArtist": {"@type": "MusicGroup", "name": "BC Band"},
        "publisher": {"@type": "MusicGroup", "name": "Tiny Label"},
        "datePublished": "19 Feb 2002 00:00:00 GMT",
        "numTracks": n,
        "keywords": ["ambient", "London"],
        "image": COVER_URL,
        "track": {
            "itemListElement": [
                {"position": i, "item": {"@type": "MusicRecording", "name": f"BC Title {i}"}}
                for i in range(1, n + 1)
            ]
        },
    }
    tralbum = {
        "trackinfo": [
            {"track_num": i, "title": f"BC Title {i}", "artist": "Guest" if compilation else None}
            for i in range(1, n + 1)
        ]
    }
    return (
        "<html><head>"
        f'<script type="application/ld+json">{json.dumps(ld)}</script></head>'
        f'<body><div data-tralbum="{html.escape(json.dumps(tralbum))}"></div></body></html>'
    )


class FakeBandcamp:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.pages: dict[str, str] = {}
        self.cover: bytes | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url)
        if url == COVER_URL and self.cover:
            return httpx.Response(200, content=self.cover)
        if url in self.pages:
            return httpx.Response(200, text=self.pages[url])
        return httpx.Response(404)


@pytest.fixture
def bc(monkeypatch: pytest.MonkeyPatch) -> FakeBandcamp:
    fake = FakeBandcamp()
    factory: Callable[[], httpx.AsyncBaseTransport] = lambda: httpx.MockTransport(fake.handler)  # noqa: E731
    monkeypatch.setattr(bandcamp, "transport_factory", factory)
    return fake


@pytest.fixture
def mb(monkeypatch: pytest.MonkeyPatch) -> FakeMusicBrainz:
    fake = FakeMusicBrainz()
    factory: Callable[[], httpx.AsyncBaseTransport] = lambda: httpx.MockTransport(fake.handler)  # noqa: E731
    monkeypatch.setattr(musicbrainz, "transport_factory", factory)
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    return fake


async def _edge_album(db: AsyncSession, scanned: dict[str, Track]) -> tuple[Album, list[Track]]:
    tracks = sorted(
        (t for t in scanned.values() if t.relative_path.startswith("Edge Case")),
        key=lambda t: t.track_no or 0,
    )
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    return album, tracks


def test_album_url_check() -> None:
    assert bandcamp.check_album_url(f"{ALBUM_URL}?from=search#x") == ALBUM_URL
    for bad in (
        "http://someband.bandcamp.com/album/x",
        "https://bandcamp.com.evil.example/album/x",
        "https://someband.bandcamp.com/track/x",
        "https://someband.bandcamp.com:8443/album/x",
        "https://user@someband.bandcamp.com/album/x",
        "https://169.254.169.254/album/x",
    ):
        with pytest.raises(bandcamp.BandcampError):
            bandcamp.check_album_url(bad)


def test_parse_album_page_and_tags() -> None:
    data = bandcamp.parse_album_page(album_page(3, compilation=True))
    tags = bandcamp.suggested_tags(data)
    assert tags[2] == {
        "album": ["Questions (BC)"],
        "albumartist": ["BC Band"],
        "date": ["2002-02-19"],
        "label": ["Tiny Label"],
        "genre": ["ambient"],
        "tracktotal": ["3"],
        "title": ["BC Title 2"],
        "artist": ["Guest"],
        "tracknumber": ["2"],
    }
    with pytest.raises(bandcamp.BandcampError, match="not understood"):
        bandcamp.parse_album_page("<html>a challenge page</html>")


async def test_tag_search_lists_releases(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    mb: FakeMusicBrainz,
    bc: FakeBandcamp,
) -> None:
    album, tracks = await _edge_album(db, scanned)
    album_id, n = album.id, len(tracks)
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    await db.commit()
    mb.search = [
        {"id": "other", "title": "Other", "score": 100, "track-count": n + 3, "media": []},
        {
            "id": RELEASE,
            "title": "Questions",
            "score": 95,
            "track-count": n,
            "country": "GB",
            "date": "2019",
            "artist-credit": [{"name": "MB Artist", "artist": {"id": "a"}}],
            "label-info": [{"label": {"name": "Warp"}}],
            "media": [{"format": "CD", "track-count": n}],
        },
    ]
    r = await authed.post(f"/api/albums/{album_id}/tag-search", json={})
    assert r.status_code == 202, r.text
    job = (await run_queued(db))[-1]
    assert job.status == "done", job.error
    assert job.result is not None
    assert job.result["errors"] == {}
    rows = job.result["candidates"]
    assert [c["id"] for c in rows] == [RELEASE, "other"]  # matching track counts first
    assert not bc.requests  # Bandcamp is only read from a link
    assert (
        rows[0]["label"] == "Warp"
        and rows[0]["format"] == "CD"
        and rows[0]["artist"] == "MB Artist"
    )
    query = next(q for q in mb.requests if q[1].url.path == "/ws/2/release")[1].url.params["query"]
    assert 'artist:"Edge Case Ensemble"' in query and "tracks:" not in query


async def test_search_reports_missing_contact_and_switched_off(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], bc: FakeBandcamp
) -> None:
    album, _ = await _edge_album(db, scanned)
    album_id = album.id
    await settings_service.set_value(db, "bandcamp.enabled", False)
    await db.commit()
    await authed.post(f"/api/albums/{album_id}/tag-search", json={"album": "Something"})
    job = (await run_queued(db))[-1]
    assert job.status == "done" and job.result is not None
    assert "contact" in job.result["errors"]["musicbrainz"]
    assert job.result["album"] == "Something" and not bc.requests
    r = await authed.post(f"/api/albums/{album_id}/bandcamp", json={"url": ALBUM_URL})
    assert r.status_code == 409


async def test_bandcamp_lookup_makes_a_plan(
    authed: AsyncClient,
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    bc: FakeBandcamp,
) -> None:
    album, tracks = await _edge_album(db, scanned)
    album_id, n = album.id, len(tracks)
    path = music / tracks[0].relative_path
    bc.pages[ALBUM_URL] = album_page(n)
    bc.cover = jpeg("#654321")

    bad = await authed.post(
        f"/api/albums/{album_id}/bandcamp", json={"url": "https://evil.example/album/x"}
    )
    assert bad.status_code == 422
    r = await authed.post(
        f"/api/albums/{album_id}/bandcamp", json={"url": f"{ALBUM_URL}?from=search"}
    )
    assert r.status_code == 202, r.text
    job = (await run_queued(db))[-1]
    assert job.status == "done", job.error
    assert job.result is not None and job.result["matched"] == n and job.result["cover_found"]
    plan = (await authed.get(f"/api/plans/{job.result['plan_id']}")).json()
    assert plan["source"] == "bandcamp" and plan["status"] == "draft"  # never auto-applied
    assert plan["counts"]["by_kind"] == {"tags": n, "art": n}
    first = next(i for i in await items_of(authed, plan["id"]) if i["kind"] == "tags")["changes"]
    assert first["title"]["new"] == ["BC Title 1"] and first["albumartist"]["new"] == ["BC Band"]
    out = await approve(authed, db, plan["id"])
    assert out["status"] == "applied", out
    info = read_file(path)
    assert info.title == "BC Title 1" and info.tags["date"] == ["2002-02-19"]


async def test_musicbrainz_lookup_of_a_chosen_release(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], mb: FakeMusicBrainz
) -> None:
    album, tracks = await _edge_album(db, scanned)
    album_id = album.id
    mb.releases[RELEASE] = release_json(album, tracks)
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    await db.commit()
    bad = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={"release_id": "x"})
    assert bad.status_code == 422
    r = await authed.post(
        f"/api/albums/{album_id}/musicbrainz", json={"release_id": RELEASE, "include_art": False}
    )
    assert r.status_code == 202, r.text
    job = (await run_queued(db))[-1]
    assert job.status == "done", job.error
    assert job.result is not None and job.result["release_id"] == RELEASE
    # Straight to the chosen release: no search, no recording lookups.
    assert [q.url.path for _, q in mb.requests] == [f"/ws/2/release/{RELEASE}"]


CHALLENGE = (  # what Bandcamp sends automated clients since late 2026, not only for search
    '<!DOCTYPE html><html lang="en"><head><link href="/_fs-ch-1T1wmsGaOgGaSxcX/assets/styles.css"'
    ' rel="stylesheet" /><title>Client Challenge</title></head><body></body></html>'
)


async def test_bandcamp_browser_check_is_explained(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=CHALLENGE, headers={"content-type": "text/html"})

    monkeypatch.setattr(bandcamp, "transport_factory", lambda: httpx.MockTransport(handler))
    async with bandcamp.Client() as client:
        with pytest.raises(bandcamp.BandcampError, match="refusing automated requests"):
            await client.album(ALBUM_URL)


async def test_bandcamp_lookup_from_a_pasted_page(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], bc: FakeBandcamp
) -> None:
    """When Bandcamp refuses Krill, the user pastes the album page from their own browser: Krill
    reads it instead of fetching the page, and checks it is the page of the link."""
    album, tracks = await _edge_album(db, scanned)
    album_id, n = album.id, len(tracks)
    bc.pages[ALBUM_URL] = CHALLENGE  # fetching the page itself would be refused
    url = f"/api/albums/{album_id}/bandcamp"

    r = await authed.post(url, json={"url": ALBUM_URL, "page": CHALLENGE})
    assert r.status_code == 422 and "browser check" in r.json()["detail"]
    r = await authed.post(url, json={"url": ALBUM_URL, "page": "<html>a shop</html>"})
    assert r.status_code == 422 and "not understood" in r.json()["detail"]
    other = album_page(n).replace(
        '"@type": "MusicAlbum"', '"@type": "MusicAlbum", "@id": "https://x.bandcamp.com/album/y"'
    )
    r = await authed.post(url, json={"url": ALBUM_URL, "page": other})
    assert r.status_code == 422 and "another album" in r.json()["detail"]

    own = album_page(n).replace(
        '"@type": "MusicAlbum"', f'"@type": "MusicAlbum", "@id": "{ALBUM_URL}"'
    )
    r = await authed.post(url, json={"url": ALBUM_URL, "page": own, "include_art": False})
    assert r.status_code == 202, r.text
    job = (await run_queued(db))[-1]
    assert job.status == "done", job.error
    assert job.result is not None and job.result["matched"] == n
    assert not [q for q in bc.requests if str(q.url) == ALBUM_URL]  # never fetched
    plan = (await authed.get(f"/api/plans/{job.result['plan_id']}")).json()
    assert plan["counts"]["by_kind"] == {"tags": n}
