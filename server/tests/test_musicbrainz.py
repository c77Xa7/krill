"""MusicBrainz suggestions (T4.6) against a mocked API: rate limit, User-Agent, release lookup by
ID and by search, and results that become plans for review (never applied automatically)."""

import itertools
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__, settings_service
from app.library import musicbrainz
from app.library.models import Album, Track
from app.library.reader import read_embedded_art, read_file
from tests.test_bulk import approve, items_of
from tests.test_personal import fresh, run_queued
from tests.test_plans import jpeg

RELEASE = "11111111-2222-4333-8444-555555555555"
CONTACT = "owner@example.com"


def release_json(album: Album, tracks: list[Track], release_id: str = RELEASE) -> dict[str, Any]:
    return {
        "id": release_id,
        "title": f"{album.title} (MB)",
        "date": "2019-05-01",
        "release-group": {"id": "rg-0001"},
        "label-info": [{"label": {"name": n}} for n in ("Warp", "Ninja Tune")],
        "artist-credit": [{"name": "MB Artist", "joinphrase": "", "artist": {"id": "ar-1"}}],
        "media": [
            {
                "position": 1,
                "track-count": len(tracks),
                "tracks": [
                    {
                        "id": f"rt-{i}",
                        "position": i,
                        "title": f"MB Title {i}",
                        "recording": {"id": f"rec-{i}", "title": f"MB Title {i}"},
                    }
                    for i in range(1, len(tracks) + 1)
                ],
            }
        ],
    }


class FakeMusicBrainz:
    def __init__(self) -> None:
        self.requests: list[tuple[float, httpx.Request]] = []
        self.releases: dict[str, dict[str, Any]] = {}
        self.search: list[dict[str, Any]] = []
        self.cover: bytes | None = None
        self.group_cover: bytes | None = None
        self.cover_failures = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append((time.monotonic(), request))
        path = request.url.path
        if request.url.host == "coverartarchive.org":
            if self.cover_failures:
                self.cover_failures -= 1
                raise httpx.ConnectTimeout("slow")
            data = self.group_cover if path.startswith("/release-group/") else self.cover
            return httpx.Response(200, content=data) if data else httpx.Response(404)
        if path.startswith("/ws/2/release/"):
            rel = self.releases.get(path.rsplit("/", 1)[1])
            return httpx.Response(200, json=rel) if rel else httpx.Response(404)
        if path == "/ws/2/release":
            return httpx.Response(200, json={"releases": self.search})
        if path.startswith("/ws/2/recording/"):
            return httpx.Response(200, json={"releases": []})
        return httpx.Response(404)


@pytest.fixture
def mb(monkeypatch: pytest.MonkeyPatch) -> FakeMusicBrainz:
    fake = FakeMusicBrainz()
    factory: Callable[[], httpx.AsyncBaseTransport] = lambda: httpx.MockTransport(fake.handler)  # noqa: E731
    monkeypatch.setattr(musicbrainz, "transport_factory", factory)
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(musicbrainz.MIN_INTERVAL))
    return fake


async def test_rate_limit_and_user_agent(mb: FakeMusicBrainz) -> None:
    mb.releases[RELEASE] = {"id": RELEASE}
    async with musicbrainz.Client(CONTACT) as client:
        for _ in range(3):
            await client.release(RELEASE)
    times = [t for t, _ in mb.requests]
    assert len(times) == 3
    assert all(b - a >= musicbrainz.MIN_INTERVAL - 0.02 for a, b in itertools.pairwise(times))
    for _, req in mb.requests:
        assert req.headers["user-agent"] == f"Krill/{__version__} ( {CONTACT} )"
        assert req.url.params["fmt"] == "json"
    with pytest.raises(musicbrainz.MusicBrainzError, match="contact"):
        musicbrainz.Client("")


async def _album_tracks(db: AsyncSession, scanned: dict[str, Track], prefix: str) -> list[Track]:
    tracks = sorted(
        (t for t in scanned.values() if t.relative_path.startswith(prefix)),
        key=lambda t: t.track_no or 0,
    )
    assert tracks and tracks[0].album_id
    return tracks


async def test_lookup_by_release_id_makes_a_plan(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track],
    mb: FakeMusicBrainz,
) -> None:  # fmt: skip
    tracks = await _album_tracks(db, scanned, "Edge Case")
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    album_id, n = album.id, len(tracks)
    track_ids = [t.id for t in tracks]
    paths = [music / t.relative_path for t in tracks]
    # One track has no genre; the others keep theirs.
    r = await authed.post(f"/api/tracks/{track_ids[0]}/tags", json={"changes": {"genre": None}})
    assert r.status_code == 202, r.text
    await run_queued(db)
    db.expire_all()  # writing a tag reads the album again
    tracks = [await fresh(db, i) for i in track_ids]
    album = await db.get(Album, album_id)
    assert album is not None
    album.mb_release_id = RELEASE
    release = release_json(album, tracks)
    release |= {"barcode": "0123456789012", "genres": [{"name": "deep house", "count": 2}]}
    release["release-group"]["first-release-date"] = "1994-03"
    release["label-info"][0]["catalog-number"] = "WARP 1"
    release["label-info"][1]["catalog-number"] = "[none]"
    release["media"][0]["format"] = '12" Vinyl'
    release["media"][0]["tracks"][0]["recording"]["isrcs"] = ["GBAYE9400001"]
    mb.releases[RELEASE] = release
    mb.cover = jpeg("#123456")
    await db.commit()

    # No contact yet: refused before any request.
    r = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={})
    assert r.status_code == 409 and "contact" in r.json()["detail"]
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    await db.commit()

    r = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={"include_art": True})
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    job = jobs[-1]
    assert job.status == "done", job.error
    assert job.result is not None
    assert job.result["matched"] == n and job.result["cover_found"] is True
    plan_id = job.result["plan_id"]

    plan = (await authed.get(f"/api/plans/{plan_id}")).json()
    assert plan["source"] == "musicbrainz" and plan["status"] == "draft"  # never auto-applied
    assert plan["counts"]["by_kind"]["tags"] == n
    assert plan["counts"]["by_kind"]["art"] == n
    items = [i for i in await items_of(authed, plan_id) if i["kind"] == "tags"]
    first = items[0]["changes"]
    assert first["title"]["new"] == ["MB Title 1"]
    assert first["musicbrainz_albumid"]["new"] == [RELEASE]
    assert first["musicbrainz_trackid"]["new"] == ["rec-1"]
    assert first["album"]["new"] == ["Questions? Answers: All* (MB)"]
    assert first["date"]["new"] == ["2019-05-01"]
    assert first["label"]["new"] == ["Warp", "Ninja Tune"]
    more = {
        "originaldate": ["1994-03"],
        "catalognumber": ["WARP 1"],
        "barcode": ["0123456789012"],
        "media": ['12" Vinyl'],
        "isrc": ["GBAYE9400001"],
        "genre": ["Deep House"],
    }
    assert {f: first[f]["new"] for f in more} == more
    assert n > 1 and all("genre" not in i["changes"] for i in items[1:])

    out = await approve(authed, db, plan_id)
    assert out["status"] == "applied", out
    info = read_file(paths[0])
    assert info.title == "MB Title 1"
    assert info.tags["musicbrainz_albumid"] == [RELEASE]
    assert info.tags["label"] == ["Warp", "Ninja Tune"]
    assert {f: info.tags.get(f) for f in more} == more
    assert read_embedded_art(paths[0]) == mb.cover

    # Looking up again finds nothing to change (the album regrouped under its new title).
    moved = await fresh(db, track_ids[0])
    assert moved.album_id is not None
    r = await authed.post(f"/api/albums/{moved.album_id}/musicbrainz", json={"include_art": True})
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert jobs[-1].result is not None and jobs[-1].result["plan_id"] is None


async def test_lookup_by_search_and_low_scores(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], mb: FakeMusicBrainz
) -> None:
    tracks = await _album_tracks(db, scanned, "Edge Case")
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    album_id = album.id
    # No IDs to go on, so the lookup searches.
    album.mb_release_id = None
    for t in tracks:
        t.mb_recording_id = None
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    other = "99999999-2222-4333-8444-555555555555"
    mb.releases[other] = release_json(album, tracks, other)
    mb.search = [{"id": other, "score": 70}]
    await db.commit()

    await authed.post(f"/api/albums/{album_id}/musicbrainz", json={"include_art": False})
    jobs = await run_queued(db)
    assert jobs[-1].status == "failed" and "closely enough" in (jobs[-1].error or "")
    search = next(req for _, req in mb.requests if req.url.path == "/ws/2/release")
    query = search.url.params["query"]
    assert 'artist:"Edge Case Ensemble"' in query and f"tracks:{len(tracks)}" in query

    mb.search = [{"id": other, "score": 100}]
    await authed.post(f"/api/albums/{album_id}/musicbrainz", json={"include_art": False})
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert jobs[-1].result is not None
    plan = (await authed.get(f"/api/plans/{jobs[-1].result['plan_id']}")).json()
    assert plan["counts"]["by_kind"] == {"tags": len(tracks)}


async def test_lookup_switched_off(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    track = next(iter(scanned.values()))
    album_id = track.album_id
    await settings_service.set_value(db, "musicbrainz.enabled", False)
    await db.commit()
    r = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={})
    assert r.status_code == 409 and "turned off" in r.json()["detail"]
    assert (await authed.post("/api/albums/999999/musicbrainz", json={})).status_code == 404


async def test_busy_answers_are_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    """MusicBrainz answers 503 to many requests within the rate limit; a dozen in a row still work,
    and when it stays busy the message says so instead of "answered 503"."""
    answers = [503] * 12 + [200]
    waits: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        code = answers.pop(0) if answers else 503
        if code == 503:
            return httpx.Response(503, headers={"Retry-After": "1"}, json={"error": "busy"})
        return httpx.Response(200, json={"releases": [{"id": RELEASE}]})

    async def fake_sleep(s: float) -> None:
        waits.append(s)

    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(handler))
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    monkeypatch.setattr(musicbrainz.asyncio, "sleep", fake_sleep)
    async with musicbrainz.Client(CONTACT) as client:
        found = await client.search_candidates("Artist", "Album")
        assert [r["id"] for r in found] == [RELEASE]
        assert waits == [1.0] * 12
        waits.clear()
        with pytest.raises(musicbrainz.MusicBrainzError, match="busy at the moment"):
            await client.search_candidates("Artist", "Album")
        assert len(waits) == musicbrainz.ATTEMPTS - 1


async def test_no_answer_is_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    """A request that gets no answer is asked again; after three the message says so."""
    asked = 0
    silent = 2

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal asked
        asked += 1
        if asked <= silent:
            raise httpx.ReadTimeout("", request=request)
        return httpx.Response(200, json={"releases": [{"id": RELEASE}]})

    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(handler))
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    async with musicbrainz.Client(CONTACT) as client:
        found = await client.search_candidates("Artist", "Album")
        assert [r["id"] for r in found] == [RELEASE]
        asked, silent = 0, 99
        with pytest.raises(musicbrainz.MusicBrainzError, match="not answering"):
            await client.search_candidates("Artist", "Album")
        assert asked == musicbrainz.SILENT_TRIES


async def test_suggested_cover_replaces_the_folder_image(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track],
    mb: FakeMusicBrainz,
) -> None:  # fmt: skip
    """The album page shows the folder image before embedded art, so a suggested cover replaces
    an existing cover.jpg too; otherwise the match looks as if it changed nothing."""
    tracks = await _album_tracks(db, scanned, "Edge Case")
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    folder = music / tracks[0].folder
    (folder / "cover.jpg").write_bytes(jpeg("#000000"))
    album.art_folder_image, album.art_root_id = (
        f"{tracks[0].folder}/cover.jpg",
        tracks[0].library_root_id,
    )
    album.mb_release_id = RELEASE
    mb.releases[RELEASE] = release_json(album, tracks)
    mb.cover = jpeg("#123456")
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    album_id = album.id
    await db.commit()

    r = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={"include_art": True})
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].result is not None
    plan_id = jobs[-1].result["plan_id"]
    kinds = [i["kind"] for i in await items_of(authed, plan_id)]
    assert kinds.count("folder_image") == 1
    out = await approve(authed, db, plan_id)
    assert out["status"] == "applied", out
    assert (folder / "cover.jpg").read_bytes() == mb.cover


async def test_cover_of_another_edition_and_a_slow_archive(mb: FakeMusicBrainz) -> None:
    """An edition without a picture of its own takes the one its release group shows, and one
    failed connection to the archive is tried again."""
    mb.group_cover = jpeg("#123456")
    mb.cover_failures = 1
    async with musicbrainz.Client(CONTACT) as client:
        assert await client.front_cover("rel", "group") == mb.group_cover
        assert await client.front_cover("rel") is None
        mb.cover = jpeg("#654321")
        assert await client.front_cover("rel", "group") == mb.cover  # its own comes first


def test_labels_leaves_out_no_label() -> None:
    info = [{"label": {"name": n}} for n in ("[no label]", "Warp", "Warp")] + [{"label": None}]
    assert musicbrainz.labels({"label-info": info}) == ["Warp"]


def test_pair_without_track_numbers() -> None:
    """Tracks without a track number pair by the number their file name starts with, then, when
    the counts agree, in album order."""

    def track(i: int, rel: str, no: int | None = None, disc: int | None = None) -> Track:
        return Track(id=i, relative_path=rel, track_no=no, disc_no=disc)

    pos = {(1, n): {} for n in (1, 2, 3, 10)}
    named = [
        track(1, "A/B/10 Ten.mp3"),
        track(2, "A/B/2 Two.mp3"),
        track(3, "A/B/01. One.mp3"),
        track(4, "A/B/3 - Three.mp3"),
    ]
    assert musicbrainz.pair(named, pos, True) == {1: (1, 10), 2: (1, 2), 3: (1, 1), 4: (1, 3)}

    # No numbers anywhere: album order by file name, as the counts agree.
    bare = [track(1, "A/b.mp3"), track(2, "A/a.mp3"), track(3, "A/c.mp3"), track(4, "A/d.mp3")]
    assert musicbrainz.pair(bare, pos, True) == {2: (1, 1), 1: (1, 2), 3: (1, 3), 4: (1, 10)}

    # The tag wins over the file name; a different count never pairs by order.
    tagged = [track(1, "A/9 Nine.mp3", no=2), track(2, "A/x.mp3")]
    assert musicbrainz.pair(tagged, pos, True) == {1: (1, 2), 2: (1, 0)}
    assert musicbrainz.pair([track(1, "A/1 x.mp3", disc=2)], {(2, 1): {}}, False) == {1: (2, 1)}


async def test_lookup_without_track_numbers_matches_in_order(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], mb: FakeMusicBrainz
) -> None:
    tracks = await _album_tracks(db, scanned, "Edge Case")
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    album_id, n = album.id, len(tracks)
    album.mb_release_id = RELEASE
    mb.releases[RELEASE] = release_json(album, tracks)
    for t in tracks:
        t.track_no = None  # the files keep theirs; the lookup reads the database
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    await db.commit()

    r = await authed.post(f"/api/albums/{album_id}/musicbrainz", json={})
    assert r.status_code == 202, r.text
    job = (await run_queued(db))[-1]
    assert job.status == "done" and job.result is not None, job.error
    assert job.result["matched"] == n and job.result["unmatched_track_ids"] == []
    items = [i for i in await items_of(authed, job.result["plan_id"]) if i["kind"] == "tags"]
    assert {i["changes"]["title"]["new"][0] for i in items} == {
        f"MB Title {k}" for k in range(1, n + 1)
    }
