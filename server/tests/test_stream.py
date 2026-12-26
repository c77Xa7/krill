"""Streaming (T6.1): signed expiring URLs, range requests, content types."""

import asyncio
import time
from typing import Any, cast

import pytest
from httpx import AsyncClient
from sqlalchemy.pool import QueuePool

from app.db import get_engine
from app.library.models import Track
from app.stream import router as stream_router
from app.stream import signing
from tests.conftest import pick


async def url_for(authed: AsyncClient, track_id: int) -> str:
    r = await authed.post(f"/api/tracks/{track_id}/stream")
    assert r.status_code == 200, r.text
    return r.json()["url"]


@pytest.mark.parametrize(
    ("fmt", "media"),
    [("mp3", "audio/mpeg"), ("flac", "audio/flac"), ("m4a", "audio/mp4"), ("ogg", "audio/ogg")],
)
async def test_stream_with_ranges(
    authed: AsyncClient, scanned: dict[str, Track], fmt: str, media: str
) -> None:
    t = pick(scanned, fmt)
    size = t.file_size
    info = (await authed.post(f"/api/tracks/{t.id}/stream")).json()
    assert info["source"]["transcoded"] is False
    assert info["source"]["label"].startswith(f"Original · {fmt.upper()}")
    url = info["url"]
    # No Authorization header: the signature is the credential.
    anon = AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]
    r = await anon.get(url)
    assert r.status_code == 200
    assert r.headers["content-type"] == media
    assert r.headers["x-krill-transcoded"] == "0"
    assert len(r.content) == size
    assert r.headers["accept-ranges"] == "bytes"
    part = await anon.get(url, headers={"Range": "bytes=100-199"})
    assert part.status_code == 206
    assert part.content == r.content[100:200]
    assert part.headers["content-range"] == f"bytes 100-199/{size}"
    tail = await anon.get(url, headers={"Range": f"bytes={size - 10}-"})
    assert tail.status_code == 206 and tail.content == r.content[-10:]
    head = await anon.head(url)
    assert head.status_code == 200 and int(head.headers["content-length"]) == size


async def test_bad_urls_are_refused(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    a, b = [t for _, t in sorted(scanned.items())][:2]
    url = await url_for(authed, a.id)
    path, _, query = url.partition("?")
    params = dict(p.split("=", 1) for p in query.split("&"))
    anon = AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]
    assert (await anon.get(url)).status_code == 200
    # Another track, another user, a later expiry or a changed signature: all refused.
    assert (await anon.get(url.replace(f"/{a.id}?", f"/{b.id}?"))).status_code == 403
    assert (await anon.get(url.replace(f"u={params['u']}", "u=999"))).status_code == 403
    later = int(params["e"]) + 3600
    assert (await anon.get(url.replace(f"e={params['e']}", f"e={later}"))).status_code == 403
    sig = params["s"]
    tampered = sig[:-1] + ("A" if sig[-1] != "A" else "B")
    assert (await anon.get(url.replace(sig, tampered))).status_code == 403
    # Expired.
    past = int(time.time()) - 1
    expired = f"{path}?u={params['u']}&e={past}&s={signing.sign(int(params['u']), a.id, past)}"
    assert (await anon.get(expired)).status_code == 403
    # Getting a URL needs a signed-in user; unknown tracks are 404.
    assert (await anon.post(f"/api/tracks/{a.id}/stream")).status_code == 401
    assert (await authed.post("/api/tracks/999999/stream")).status_code == 404


async def test_replaygain_and_labels(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    with_rg = [t for t in scanned.values() if "replaygain_track_gain" in (t.tags or {})]
    assert with_rg
    info = (await authed.post(f"/api/tracks/{with_rg[0].id}/stream")).json()
    assert info["replaygain"] == {
        "track_gain": -6.5, "track_peak": 0.988525, "album_gain": -7.1, "album_peak": 0.999969,
    }  # fmt: skip
    t = Track(format="flac", bit_depth=24, sample_rate=96000, bitrate=2_000_000)
    assert stream_router.source_label(t) == "Original · FLAC 24/96"
    t = Track(format="mp3", bitrate=320_000, sample_rate=44100)
    assert stream_router.source_label(t) == "Original · MP3 320 kbps"
    t = Track(format="opus", tags={"r128_track_gain": ["-1280"]})
    assert stream_router.replaygain(t).track_gain == 0.0


async def test_cast_links_are_signed_and_under_the_public_path(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    """Decisions 141 and 142: a Chromecast gets the media type and links it can open by itself."""
    t = pick(scanned, "flac")
    info = (await authed.post(f"/api/tracks/{t.id}/stream")).json()
    assert info["content_type"] == "audio/flac"
    art, cast = info["art_url"], info["cast_url"]
    assert art.startswith(f"/s/cast/art/{t.id}?") and cast.startswith(f"/s/cast/stream/{t.id}?")
    anon = AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]
    r = await anon.get(cast, headers={"Range": "bytes=0-99"})
    assert (r.status_code, r.headers["content-type"], len(r.content)) == (206, "audio/flac", 100)
    r = await anon.get(art)
    assert r.status_code == 200
    assert r.headers["content-type"] in ("image/jpeg", "image/svg+xml")
    # The cover link is no stream link, a stream signature opens no cover, and neither opens
    # another track.
    path, _, query = art.partition("?")
    assert (await anon.get(f"/s/cast/stream/{t.id}?{query}")).status_code == 403
    assert (await anon.get(f"/s/cast/stream/{t.id}?{query}&v=art")).status_code == 403
    assert (await anon.get(f"{path}?{cast.partition('?')[2]}")).status_code == 403
    assert (await anon.get(art.replace(f"/{t.id}?", "/999999?"))).status_code == 403
    assert (await anon.get(cast.replace(f"/{t.id}?", "/999999?"))).status_code == 403
    assert (await anon.get(f"/s/cast/stream/{t.id}")).status_code == 422
    # With a public address the links are absolute, so a phone on a VPN can still cast.
    await authed.put(
        "/api/share/settings", json={"enabled": False, "public_url": "https://music.example/"}
    )
    info = (await authed.post(f"/api/tracks/{t.id}/stream")).json()
    assert info["cast_url"].startswith(f"https://music.example/s/cast/stream/{t.id}?")
    assert info["art_url"].startswith(f"https://music.example/s/cast/art/{t.id}?")
    assert info["url"].startswith("/api/stream/")


async def test_a_stream_being_sent_holds_no_database_connection(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    """A paused player reads its stream for hours: with a connection held for each one, a few
    streams used up the pool and every page waited for it."""
    url = await url_for(authed, pick(scanned, "mp3").id)
    path, _, query = url.partition("?")
    started, let_go = asyncio.Event(), asyncio.Event()
    pool = cast(QueuePool, get_engine().pool)
    before = pool.checkedout()

    async def send(message: Any) -> None:
        if message["type"] == "http.response.body":
            started.set()
            await let_go.wait()

    async def receive() -> Any:
        await asyncio.Event().wait()

    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"}, "http_version": "1.1",
        "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(), "root_path": "",
        "query_string": query.encode(), "headers": [], "client": ("test", 1),
        "server": ("test", 80),
    }  # fmt: skip
    request = asyncio.create_task(authed.app(scope, receive, send))  # type: ignore[attr-defined]
    await asyncio.wait_for(started.wait(), 10)
    held = pool.checkedout() - before
    let_go.set()
    await request
    assert held == 0
