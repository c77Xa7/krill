"""Settings, Library, Pictures: a cover for every album without one, as a plan (decision 193)."""

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import worker
from app.library import musicbrainz, pictures
from app.library.models import Album, ChangePlan, ChangePlanItem, Track
from app.models import Job
from tests.test_plans import jpeg

RELEASE = "11111111-2222-3333-4444-555555555555"


class Web:
    """Deezer knows the albums in `deezer`; the Cover Art Archive has RELEASE's cover."""

    def __init__(self) -> None:
        self.deezer: list[dict[str, object]] = []
        self.asked: list[str] = []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.asked.append(req.url.host)
        if req.url.host == "coverartarchive.org":
            known = RELEASE in req.url.path
            return httpx.Response(200, content=jpeg("#00FF00")) if known else httpx.Response(404)
        if req.url.path == "/search/album":
            return httpx.Response(200, json={"data": self.deezer})
        if req.url.host == "covers.test":
            return httpx.Response(200, content=jpeg("#0000FF"))
        return httpx.Response(200, json={"releases": []})


@pytest.fixture
def web(monkeypatch: pytest.MonkeyPatch) -> Web:
    w = Web()
    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(w))
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    monkeypatch.setattr(pictures, "deezer_limiter", musicbrainz.RateLimiter(0))
    return w


async def _look(authed: AsyncClient, db: AsyncSession) -> dict[str, object]:
    r = await authed.post("/api/library/find-covers")
    assert r.status_code == 202, r.text
    # Pressed twice: the same job.
    assert (await authed.post("/api/library/find-covers")).json()["id"] == r.json()["id"]
    assert await worker.run_once("slow", slow=True)
    db.expire_all()
    job = await db.get(Job, r.json()["id"])
    assert job is not None and job.status == "done", job and job.error
    assert job.result is not None
    return job.result


async def _bare(db: AsyncSession, n: int) -> list[Album]:
    """Only these albums count as without a cover."""
    await db.execute(update(Album).values(art_track_id=None, art_folder_image="cover.jpg"))
    q = select(Album).join(Track, Track.album_id == Album.id).where(Track.format == "flac")
    albums = list((await db.execute(q.distinct().order_by(Album.id).limit(n))).scalars())
    for a in albums:
        a.art_folder_image = None
    await db.commit()
    return albums


async def test_covers_become_one_plan(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], web: Web
) -> None:
    await settings_service.set_value(db, "musicbrainz.contact", "https://krill.test")
    one, two = await _bare(db, 2)
    ids = {one.id, two.id}
    one.mb_release_id = RELEASE
    await db.commit()

    def hit(title: str, artist: str, cover: str = "https://covers.test/a.jpg") -> dict[str, object]:
        return {"title": title, "artist": {"name": artist}, "cover_xl": cover}

    web.deezer = [
        hit(two.title, "Somebody Else"),
        hit(two.title + " II", two.album_artist),
        hit(two.title.upper(), two.album_artist),
    ]
    out = await _look(authed, db)
    assert (out["total"], out["found"], out["note"]) == (2, 2, None)
    plan = await db.get(ChangePlan, out["plan_id"])
    assert plan is not None
    # Waiting for the user: nothing was written.
    assert (plan.status, plan.title) == ("draft", "Album artwork for 2 albums")
    rows = await db.execute(
        select(ChangePlanItem.image_id, Track.album_id)
        .join(Track, Track.id == ChangePlanItem.track_id)
        .where(ChangePlanItem.plan_id == plan.id)
    )
    pairs = {(image, album) for image, album in rows}
    assert {album for _, album in pairs} == ids
    assert len({image for image, _ in pairs}) == len(pairs) == 2  # each album its own


async def test_without_a_match_or_a_contact(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], web: Web
) -> None:
    (album,) = await _bare(db, 1)
    stand_in = "https://covers.test/images/cover//1000x1000.jpg"
    web.deezer = [
        {
            "title": album.title,
            "artist": {"name": album.album_artist},
            "cover_xl": stand_in,
        }
    ]
    out = await _look(authed, db)
    assert (out["total"], out["found"], out["plan_id"]) == (1, 0, None)
    assert "Only Deezer" in str(out["note"])
    assert set(web.asked) == {"api.deezer.com"}  # MusicBrainz wants a contact first
