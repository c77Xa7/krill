"""The Mixes Feed: SoundCloud credentials, followed accounts and their uploads (PROJECT.md 6.14).

SoundCloud is never called: every request goes to FakeSoundCloud through httpx.MockTransport.
"""

import base64
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import crypto
from app.models import Job
from app.radio import soundcloud
from app.radio.models import SoundCloudConfig, SoundCloudUpload
from tests.test_personal import run_queued

CID, SECRET = "client-id-1234", "very-secret-abcd"
USER = "soundcloud:users:1"
API = "https://api.soundcloud.com"


def track(i: int, **kw: Any) -> dict[str, Any]:
    return {
        "kind": "track",
        "urn": f"soundcloud:tracks:{i}",
        "title": f"Mix {i:03d}",
        "permalink_url": f"https://soundcloud.com/djone/mix-{i}",
        "artwork_url": f"https://i1.sndcdn.com/artworks-{i}-large.jpg",
        "created_at": f"2026/{1 + i % 12:02d}/01 12:00:00 +0000",
        "duration": 3_600_000 + i,
        "genre": "Techno" if i % 2 else "House",
        "tag_list": 'dj "deep house" live',
        "description": "Recorded live.",
        "playback_count": 10 * i,
        "favoritings_count": i,
        "user": {
            "kind": "user",
            "urn": USER,
            "username": "DJ One",
            "avatar_url": "https://i1.sndcdn.com/avatars-1-large.jpg",
            "permalink_url": "https://soundcloud.com/djone",
        },
        **kw,
    }


class FakeSoundCloud:
    def __init__(self) -> None:
        self.tokens = 0
        self.refreshes = 0
        self.valid: str | None = None
        self.reject = False
        self.busy = 0
        self.tracks = [track(i) for i in range(150)]
        self.requests: list[httpx.Request] = []

    def _token(self, prefix: str) -> httpx.Response:
        self.valid = f"{prefix}{self.tokens + self.refreshes}"
        return httpx.Response(
            200,
            json={
                "access_token": self.valid,
                "refresh_token": f"ref-{self.valid}",
                "expires_in": 3599,
            },
        )

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url.copy_with(query=None))
        q = dict(request.url.params)
        if url == soundcloud.TOKEN_URL:
            body = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            if body["grant_type"] == "client_credentials":
                basic = base64.b64encode(f"{CID}:{SECRET}".encode()).decode()
                if self.reject or request.headers.get("authorization") != f"Basic {basic}":
                    return httpx.Response(401, json={"error": "invalid_client"})
                self.tokens += 1
                return self._token("cc")
            assert body["grant_type"] == "refresh_token"
            assert (body["client_id"], body["client_secret"]) == (CID, SECRET)
            self.refreshes += 1
            return self._token("rt")
        if request.headers.get("authorization") != f"OAuth {self.valid}":
            return httpx.Response(401)
        if self.busy:
            self.busy -= 1
            return httpx.Response(429, headers={"retry-after": "2"})
        if url == f"{API}/resolve":
            if q["url"] == "https://soundcloud.com/djone":
                return httpx.Response(302, headers={"location": f"{API}/users/{USER}"})
            return httpx.Response(404)
        if url == f"{API}/users/{USER}":
            return httpx.Response(200, json=track(0)["user"])
        if url == f"{API}/users/{USER}/tracks":
            assert q["linked_partitioning"] == "true"
            start = int(q.get("cursor", 0))
            page = self.tracks[start : start + 100]
            more = start + 100 < len(self.tracks)
            nxt = f"{API}/users/{USER}/tracks?cursor={start + 100}&linked_partitioning=true"
            return httpx.Response(
                200, json={"collection": page, "next_href": nxt if more else None}
            )
        return httpx.Response(404)


@pytest.fixture
def sc(monkeypatch: pytest.MonkeyPatch) -> FakeSoundCloud:
    fake = FakeSoundCloud()
    waits: list[float] = []

    async def no_sleep(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(soundcloud, "transport_factory", lambda: httpx.MockTransport(fake.handler))
    monkeypatch.setattr(soundcloud, "sleep", no_sleep)
    fake.waits = waits  # type: ignore[attr-defined]
    return fake


async def connect(authed: AsyncClient) -> None:
    r = await authed.put(
        "/api/soundcloud/credentials", json={"client_id": CID, "client_secret": SECRET}
    )
    assert r.status_code == 200, r.text


async def follow(
    authed: AsyncClient, account: str = "https://soundcloud.com/djone/mix-3"
) -> dict[str, Any]:
    r = await authed.post("/api/soundcloud/follows", json={"account": account})
    assert r.status_code == 201, r.text
    return r.json()


async def feed(authed: AsyncClient, **params: Any) -> dict[str, Any]:
    r = await authed.get("/api/soundcloud/feed", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_profile_url_and_art() -> None:
    assert soundcloud.profile_url("djone") == "https://soundcloud.com/djone"
    assert soundcloud.profile_url(" soundcloud.com/djone ") == "https://soundcloud.com/djone"
    assert soundcloud.profile_url("https://m.soundcloud.com/djone/sets/x?y=1") == (
        "https://soundcloud.com/djone"
    )
    for bad in (
        "https://evil.example/djone",
        "javascript:alert(1)",
        "two words",
        "",
        "ftp://soundcloud.com/a",
    ):
        with pytest.raises(ValueError):
            soundcloud.profile_url(bad)
    assert (
        soundcloud.big_art("https://i1.sndcdn.com/a-large.jpg")
        == "https://i1.sndcdn.com/a-t500x500.jpg"
    )
    assert soundcloud.big_art("http://insecure/a-large.jpg") is None
    assert soundcloud.tags('dj "deep house" live dj') == ["dj", "deep house", "live"]
    assert soundcloud.tags('broken "quote') == ["broken", "quote"]


async def test_credentials_are_never_returned(
    authed: AsyncClient, db: AsyncSession, sc: FakeSoundCloud
) -> None:
    sc.reject = True
    r = await authed.put(
        "/api/soundcloud/credentials", json={"client_id": CID, "client_secret": SECRET}
    )
    assert r.status_code == 422 and SECRET not in r.text
    r = await authed.put(
        "/api/soundcloud/credentials", json={"client_id": CID, "client_secret": "x y"}
    )
    assert r.status_code == 422 and "x y" not in r.text
    assert not (await authed.get("/api/soundcloud/settings")).json()["configured"]

    sc.reject = False
    r = await authed.put(
        "/api/soundcloud/credentials", json={"client_id": CID, "client_secret": SECRET}
    )
    assert r.status_code == 200
    assert r.json() == {"configured": True, "client_id": CID, "secret_last4": "abcd", "follows": 0}
    for path in ("/api/soundcloud/settings", "/api/soundcloud/feed/info"):
        assert SECRET not in (await authed.get(path)).text
    cfg = await db.scalar(select(SoundCloudConfig))
    assert cfg is not None and SECRET not in cfg.client_secret_enc
    assert crypto.decrypt(soundcloud.SECRET, cfg.client_secret_enc) == SECRET
    assert cfg.access_token_enc and "cc1" not in cfg.access_token_enc

    r = await authed.post("/api/soundcloud/credentials/test")
    assert r.status_code == 200 and SECRET not in r.text
    assert sc.refreshes == 1  # a test renews the token, with the refresh token first

    r = await authed.delete("/api/soundcloud/credentials")
    assert r.json()["configured"] is False
    assert (await authed.post("/api/soundcloud/feed/refresh")).status_code == 409


async def test_follow_refresh_and_unfollow(
    authed: AsyncClient, db: AsyncSession, sc: FakeSoundCloud
) -> None:
    r = await authed.post("/api/soundcloud/follows", json={"account": "djone"})
    assert r.status_code == 409  # no credentials yet
    await connect(authed)
    r = await authed.post("/api/soundcloud/follows", json={"account": "https://evil.example/djone"})
    assert r.status_code == 422
    r = await authed.post("/api/soundcloud/follows", json={"account": "nobody"})
    assert r.status_code == 404

    f = await follow(authed)
    assert (f["username"], f["avatar_url"]) == (
        "DJ One",
        "https://i1.sndcdn.com/avatars-1-t500x500.jpg",
    )
    assert (await follow(authed, "djone"))["id"] == f["id"]  # following again changes nothing

    jobs = await run_queued(db)  # following queued one refresh
    assert [j.type for j in jobs] == ["soundcloud_feed"] and jobs[0].status == "done", jobs[0].error
    assert jobs[0].result == {"uploads": 150, "accounts": 1, "notes": []}
    assert sc.tokens == 1  # the token from saving the credentials was reused
    page = await feed(authed, limit=200)
    assert page["total"] == 150 and page["next_offset"] is None
    newest = page["items"][0]
    assert newest["uploaded_at"].startswith("2026-12-01")
    one = next(x for x in page["items"] if x["title"] == "Mix 001")
    assert one["artwork_url"] == "https://i1.sndcdn.com/artworks-1-t500x500.jpg"
    assert (one["account"], one["genre"], one["duration_ms"], one["likes_count"]) == (
        "DJ One", "Techno", 3_600_001, 1
    )  # fmt: skip
    assert one["tags"] == ["dj", "deep house", "live"] and one["mix_id"] is None

    # The token expired: the refresh token renews it. Then SoundCloud revokes it: a 401 renews.
    await db.execute(
        update(SoundCloudConfig).values(token_expires_at=datetime.now(UTC) - timedelta(minutes=1))
    )
    await db.commit()
    sc.tracks = sc.tracks[:120]  # 30 uploads deleted on SoundCloud
    sc.busy = 1  # and one 429 on the way
    await authed.post("/api/soundcloud/feed/refresh")
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert sc.refreshes == 1 and sc.waits == [2.0]  # type: ignore[attr-defined]
    assert (await feed(authed))["total"] == 120

    sc.valid = "revoked"
    await authed.post("/api/soundcloud/feed/refresh")
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert sc.refreshes == 2

    # Wrong credentials now: the refresh fails with a message, and nothing is lost.
    sc.valid, sc.reject = "revoked", True
    await db.execute(update(SoundCloudConfig).values(refresh_token_enc=None))
    await db.commit()
    await authed.post("/api/soundcloud/feed/refresh")
    jobs = await run_queued(db)
    assert jobs[-1].status == "failed" and "did not accept" in (jobs[-1].error or "")
    assert (await feed(authed))["total"] == 120

    follows = (await authed.get("/api/soundcloud/follows")).json()
    assert [(x["username"], x["uploads"]) for x in follows] == [("DJ One", 120)]
    r = await authed.delete(f"/api/soundcloud/follows/{f['id']}")
    assert r.status_code == 204
    assert (await feed(authed))["total"] == 0
    assert await db.scalar(select(SoundCloudUpload.id).limit(1)) is None


async def test_filters_save_and_search(
    authed: AsyncClient, db: AsyncSession, sc: FakeSoundCloud
) -> None:
    sc.tracks = [track(1), track(2), track(3, title="Sunrise Session", duration=60_000)]
    await connect(authed)
    await follow(authed)
    await run_queued(db)

    titles = lambda page: [x["title"] for x in page["items"]]  # noqa: E731
    assert titles(await feed(authed)) == ["Sunrise Session", "Mix 002", "Mix 001"]
    assert titles(await feed(authed, sort="title", desc=False)) == [
        "Mix 001",
        "Mix 002",
        "Sunrise Session",
    ]
    assert titles(await feed(authed, sort="duration", desc=False))[0] == "Sunrise Session"

    async def rules(*rs: tuple[str, str, Any], op: str = "and") -> list[str]:
        keys = [{"field": f, "op": o, "value": v} for f, o, v in rs]
        return titles(await feed(authed, filter=json.dumps({"op": op, "rules": keys})))

    assert await rules(("genre", "eq", "techno")) == ["Sunrise Session", "Mix 001"]
    assert await rules(("duration", "lte", 60)) == ["Sunrise Session"]
    assert await rules(("title", "contains", "002"), ("duration", "lte", 60), op="or") == [
        "Sunrise Session",
        "Mix 002",
    ]
    for wrong in ("{", json.dumps({"rules": [{"field": "path", "op": "eq", "value": "x"}]})):
        r = await authed.get("/api/soundcloud/feed", params={"filter": wrong})
        assert r.status_code == 422
    assert titles(await feed(authed, q="deep house")) == titles(await feed(authed))
    assert titles(await feed(authed, q="sunrise")) == ["Sunrise Session"]
    march = (("uploaded", "gte", "2026-03-01"), ("uploaded", "lt", "2026-04-01"))
    assert await rules(*march) == ["Mix 002"]
    info = (await authed.get("/api/soundcloud/feed/info")).json()
    assert info["total"] == 3 and info["genres"] == ["House", "Techno"]
    assert info["accounts"][0]["name"] == "DJ One" and info["configured"] and not info["refreshing"]
    assert len(await rules(("account", "eq", "dj one"))) == 3

    item = (await feed(authed, q="sunrise"))["items"][0]
    r = await authed.post(f"/api/soundcloud/feed/{item['id']}/save")
    assert r.status_code == 200, r.text
    mix = r.json()
    assert (mix["title"], mix["artist"], mix["source"], mix["genres"]) == (
        "Sunrise Session", "DJ One", "soundcloud", ["Techno"]
    )  # fmt: skip
    assert mix["url"] == item["permalink_url"] and mix["image_url"] == item["artwork_url"]
    assert mix["released"] == "2026-04-01"
    again = await authed.post(f"/api/soundcloud/feed/{item['id']}/save")
    assert again.json()["id"] == mix["id"]
    assert len((await authed.get("/api/mixes")).json()) == 1
    assert await rules(("saved", "eq", True)) == ["Sunrise Session"]
    assert await rules(("saved", "eq", False)) == ["Mix 002", "Mix 001"]
    assert (await feed(authed, q="sunrise"))["items"][0]["mix_id"] == mix["id"]
    # Deleting the mix makes the upload unsaved again.
    await authed.delete(f"/api/mixes/{mix['id']}")
    assert (await feed(authed, q="sunrise"))["items"][0]["mix_id"] is None

    hits = (await authed.get("/api/search", params={"q": "sunrise"})).json()["feed"]
    assert hits == [{"id": item["id"], "name": "Sunrise Session", "detail": "DJ One"}]
    assert (await authed.post("/api/soundcloud/feed/999999/save")).status_code == 404


async def test_scheduled_refresh(authed: AsyncClient, db: AsyncSession, sc: FakeSoundCloud) -> None:
    assert await soundcloud.feed_tick(db) == []  # no credentials
    await connect(authed)
    assert await soundcloud.feed_tick(db) == []  # no follows
    await follow(authed)  # queues a refresh itself
    later = datetime.now(UTC) + soundcloud.REFRESH_EVERY + timedelta(minutes=1)
    assert await soundcloud.feed_tick(db, later) == []  # that one is still waiting
    await run_queued(db)
    assert await soundcloud.feed_tick(db) == []  # it ran just now
    jobs = await soundcloud.feed_tick(db, later)
    assert [j.type for j in jobs] == ["soundcloud_feed"]
    assert await soundcloud.feed_tick(db, later) == []
    assert await db.scalar(select(Job.user_id).where(Job.id == jobs[0].id)) is not None
