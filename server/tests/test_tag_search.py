"""Find tags for an album: the tag search lists MusicBrainz candidates, and choosing one makes
a plan, never applied by the server itself. MusicBrainz is mocked."""

from collections.abc import Callable

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import musicbrainz
from app.library.models import Album, Track
from tests.test_musicbrainz import CONTACT, RELEASE, FakeMusicBrainz, release_json
from tests.test_personal import run_queued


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


async def test_tag_search_lists_releases(
    authed: AsyncClient,
    db: AsyncSession,
    scanned: dict[str, Track],
    mb: FakeMusicBrainz,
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
    assert (
        rows[0]["label"] == "Warp"
        and rows[0]["format"] == "CD"
        and rows[0]["artist"] == "MB Artist"
    )
    query = next(q for q in mb.requests if q[1].url.path == "/ws/2/release")[1].url.params["query"]
    assert 'artist:"Edge Case Ensemble"' in query and "tracks:" not in query


async def test_search_reports_missing_contact(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    album, _ = await _edge_album(db, scanned)
    album_id = album.id
    await authed.post(f"/api/albums/{album_id}/tag-search", json={"album": "Something"})
    job = (await run_queued(db))[-1]
    assert job.status == "done" and job.result is not None
    assert "contact" in job.result["errors"]["musicbrainz"]
    assert job.result["album"] == "Something"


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
