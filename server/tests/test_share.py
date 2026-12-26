"""Album share links (docs/share-links.md): off by default, one album only, 404 once unusable."""

import asyncio
import io
import logging
import shutil
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import worker
from app.library.models import Track
from app.share import service
from app.share.models import ShareLink, ShareLinkUse
from app.stream import zip as zips
from app.transcode import service as transcode


async def _turn_on(authed: AsyncClient, on: bool = True) -> None:
    r = await authed.put("/api/share/settings", json={"enabled": on, "public_url": ""})
    assert r.status_code == 200, r.text


def _albums(scanned: dict[str, Track]) -> tuple[Track, Track]:
    """A FLAC track on one album, and a track on another album."""
    flac = next(t for rel, t in sorted(scanned.items()) if rel.endswith(".flac") and t.album_id)
    other = next(t for t in scanned.values() if t.album_id and t.album_id != flac.album_id)
    return flac, other


async def _share(authed: AsyncClient, album_id: int | None, **extra: object) -> dict:
    r = await authed.post("/api/share/links", json={"album_id": album_id, **extra})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture(autouse=True)
def fresh_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service, "per_token", service.RateLimit(300, 600))
    monkeypatch.setattr(service, "per_ip", service.RateLimit(600, 600))


async def test_off_by_default_and_everything_404s(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    flac, _ = _albums(scanned)
    assert (await authed.get("/api/share/settings")).json() == {"enabled": False, "public_url": ""}
    r = await authed.post("/api/share/links", json={"album_id": flac.album_id})
    assert r.status_code == 404
    assert (await authed.get("/api/share/links")).status_code == 404

    await _turn_on(authed)
    link = await _share(authed, flac.album_id)
    assert (await authed.get(link["path"])).status_code == 200
    await _turn_on(authed, False)
    assert (await authed.get(link["path"])).status_code == 404
    assert (await authed.get(f"{link['path']}/t/{flac.id}")).status_code == 404
    assert (await authed.get(f"{link['path']}/art")).status_code == 404
    assert (await authed.post(f"/api/share/links/{link['id']}/revoke")).status_code == 404


async def test_page_and_stream_need_no_login_and_reach_one_album_only(
    authed: AsyncClient, client: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, other = _albums(scanned)
    await _turn_on(authed)
    link = await _share(authed, flac.album_id)
    anon = AsyncClient(transport=ASGITransport(app=client.app), base_url="http://test")  # type: ignore[attr-defined]  # no login

    page = await anon.get(link["path"])
    assert page.status_code == 200
    assert "text/html" in page.headers["content-type"]
    assert "script-src 'sha256-" in page.headers["content-security-policy"]
    assert flac.album is not None and flac.album in page.text
    assert f"{link['token']}/t/{flac.id}" in page.text
    assert "Original · FLAC" in page.text

    audio = await anon.get(f"{link['path']}/t/{flac.id}", headers={"Range": "bytes=0-99"})
    assert audio.status_code == 206
    assert audio.headers["x-krill-transcoded"] == "0"
    # Another album's track, a made-up track and the art of the right album only.
    assert (await anon.get(f"{link['path']}/t/{other.id}")).status_code == 404
    assert (await anon.get(f"{link['path']}/t/999999")).status_code == 404
    assert (await anon.get(f"{link['path']}/art")).status_code == 200
    # Nothing else answers to the token: the normal API still wants a login.
    assert (await anon.get(f"/api/albums/{flac.album_id}")).status_code == 401
    assert (await anon.get("/s/" + "x" * 22)).status_code == 404

    uses = (await db.execute(select(ShareLinkUse).order_by(ShareLinkUse.id))).scalars().all()
    assert [u.track_id for u in uses] == [None, flac.id]
    assert all(u.ip for u in uses)
    listed = (await authed.get("/api/share/links")).json()
    assert listed[0]["plays"] == 1 and listed[0]["uses"] == 2 and listed[0]["status"] == "active"
    assert "token" not in listed[0]


async def test_the_token_is_never_stored(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    link = await _share(authed, flac.album_id)
    token = link["token"]
    assert len(token) >= 22  # 128 random bits, URL-safe base64
    row = (await db.execute(select(ShareLink))).scalar_one()
    assert row.token_hash == service.token_hash(token) != token
    dump = (
        await db.execute(text("SELECT string_agg(t::text, ' ') FROM share_links t"))
    ).scalar_one()
    assert token not in dump


async def test_expired_revoked_and_used_up_links_404(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    expired = await _share(authed, flac.album_id, expires_days=1)
    revoked = await _share(authed, flac.album_id)
    limited = await _share(authed, flac.album_id, max_plays=1)

    row = await db.get(ShareLink, expired["id"])
    assert row is not None
    row.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    await db.commit()
    assert (await authed.get(expired["path"])).status_code == 404

    assert (await authed.post(f"/api/share/links/{revoked['id']}/revoke")).status_code == 204
    assert (await authed.get(revoked["path"])).status_code == 404

    assert (await authed.get(f"{limited['path']}/t/{flac.id}")).status_code == 200
    assert (await authed.get(limited["path"])).status_code == 404

    status = {link["id"]: link["status"] for link in (await authed.get("/api/share/links")).json()}
    assert status == {expired["id"]: "expired", revoked["id"]: "revoked", limited["id"]: "used up"}


async def test_rate_limited_per_token_and_per_ip(
    authed: AsyncClient, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    one, two = await _share(authed, flac.album_id), await _share(authed, flac.album_id)

    monkeypatch.setattr(service, "per_token", service.RateLimit(2, 600))
    assert (await authed.get(one["path"])).status_code == 200
    assert (await authed.get(one["path"])).status_code == 200
    r = await authed.get(one["path"])
    assert r.status_code == 429 and r.headers["retry-after"]
    assert (await authed.get(two["path"])).status_code == 200  # its own allowance

    monkeypatch.setattr(service, "per_token", service.RateLimit(300, 600))
    monkeypatch.setattr(service, "per_ip", service.RateLimit(1, 600))
    assert (await authed.get(two["path"])).status_code == 200
    assert (await authed.get(one["path"])).status_code == 429  # same address, other link
    # Through a Cloudflare Tunnel, visitors are told apart by the address Cloudflare names.
    for ip in ("203.0.113.7", "2001:db8::7"):
        r = await authed.get(one["path"], headers={"CF-Connecting-IP": ip})
        assert r.status_code == 200
    r = await authed.get(one["path"], headers={"CF-Connecting-IP": "203.0.113.7"})
    assert r.status_code == 429
    r = await authed.get(one["path"], headers={"CF-Connecting-IP": "not an address"})
    assert r.status_code == 429


async def test_transcoded_links_say_so_and_need_transcoding_on(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    r = await authed.post(
        "/api/share/links", json={"album_id": flac.album_id, "transcode": "mp3-192"}
    )
    assert r.status_code == 422
    assert (
        await authed.post("/api/share/links", json={"album_id": flac.album_id, "transcode": "x"})
    ).status_code == 422

    await settings_service.set_value(db, "transcode.enabled", True)
    await db.commit()
    link = await _share(authed, flac.album_id, transcode="mp3-192")
    page = await authed.get(link["path"])
    assert "Transcoded · FLAC → MP3 192 kbps" in page.text


async def test_settings_check_the_public_address(authed: AsyncClient) -> None:
    r = await authed.put(
        "/api/share/settings", json={"enabled": True, "public_url": "krill.example.ts.net"}
    )
    assert r.status_code == 422
    r = await authed.put(
        "/api/share/settings",
        json={"enabled": True, "public_url": "https://krill.example.ts.net/"},
    )
    assert r.json() == {"enabled": True, "public_url": "https://krill.example.ts.net"}


def test_rate_limit_window() -> None:
    now = [0.0]
    limit = service.RateLimit(2, 10, clock=lambda: now[0])
    assert limit.allow("a") and limit.allow("a") and not limit.allow("a")
    assert limit.allow("b")
    now[0] = 10.5
    assert limit.allow("a")


def test_rate_limit_forgets_keys() -> None:
    now = [0.0]
    limit = service.RateLimit(1, 10, clock=lambda: now[0], max_keys=3)
    for key in "abcdef":  # a flood of new keys: only the newest stay
        assert limit.allow(key)
    assert len(limit._hits) <= 4  # pyright: ignore[reportPrivateUsage]
    assert not limit.allow("f")
    now[0] = 11
    assert limit.allow("g")
    assert list(limit._hits) == ["g"]  # pyright: ignore[reportPrivateUsage]


async def test_made_up_tokens_are_not_remembered_and_ipv6_counts_per_network(
    authed: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _turn_on(authed)
    for i in range(3):
        assert (await authed.get(f"/s/made-up-token-number-{i}")).status_code == 404
    assert not service.per_token._hits  # pyright: ignore[reportPrivateUsage]
    monkeypatch.setattr(service, "per_ip", service.RateLimit(1, 600))
    got = [
        (await authed.get("/s/" + "x" * 22, headers={"CF-Connecting-IP": ip})).status_code
        for ip in ("2001:db8::1", "2001:db8::2", "2001:db8:0:1::1")
    ]
    assert got == [404, 429, 404]


async def test_the_play_limit_holds_for_any_range(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    link = await _share(authed, flac.album_id, max_plays=2)
    url = f"{link['path']}/t/{flac.id}"

    async def ask(ip: str, rng: str) -> int:
        return (await authed.get(url, headers={"CF-Connecting-IP": ip, "Range": rng})).status_code

    async def plays() -> int:
        return (await authed.get("/api/share/links")).json()[0]["plays"]

    # Skipping the first byte is a play as well.
    assert await ask("203.0.113.1", "bytes=1-") == 206
    assert await plays() == 1
    # The last play, and the rest of its track for the same visitor only.
    assert await ask("203.0.113.2", "bytes=0-") == 206
    assert await ask("203.0.113.2", "bytes=500-") == 206
    assert await plays() == 2
    assert await ask("203.0.113.2", "bytes=0-") == 404
    assert await ask("203.0.113.3", "bytes=500-") == 404
    assert await plays() == 2


async def test_the_view_limit_counts_visitors_and_keeps_new_ones_out(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    link = await _share(authed, flac.album_id, max_views=2, max_zips=None)
    assert (link["max_views"], link["views"]) == (2, 0)

    async def ask(ip: str, path: str = "") -> int:
        return (await authed.get(link["path"] + path, headers={"CF-Connecting-IP": ip})).status_code

    async def views() -> int:
        return (await authed.get("/api/share/links")).json()[0]["views"]

    # A chat app that fetches the page for a preview is not a view; the cover is one, once.
    assert await ask("203.0.113.9") == 200
    assert await views() == 0
    first = "203.0.113.1"
    got = await asyncio.gather(*[ask(first, p) for p in ("/art", "/art", f"/t/{flac.id}")])
    assert got == [200, 200, 200] and await views() == 1
    # Going straight to a track or the ZIP is a view too. An unknown track is not.
    assert await ask("203.0.113.3", "/t/999999") == 404
    assert await views() == 1
    assert await ask("203.0.113.2", "/zip") == 200
    assert await views() == 2
    assert (await authed.get("/api/share/links")).json()[0]["status"] == "used up"

    # Nobody new; the two who are in carry on, until six hours later.
    for path in ("", "/art", f"/t/{flac.id}", "/zip"):
        assert await ask("203.0.113.3", path) == 404
        assert await ask(first, path) == 200
    assert await views() == 2
    for use in (await db.execute(select(ShareLinkUse))).scalars():
        use.at -= timedelta(hours=6)
    await db.commit()
    assert await ask(first) == 404
    r = await authed.post("/api/share/links", json={"album_id": flac.album_id, "max_views": 0})
    assert r.status_code == 422


async def test_requests_at_once_cannot_share_the_last_play(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    link = await _share(authed, flac.album_id, max_plays=1)
    got = await asyncio.gather(*[authed.get(f"{link['path']}/t/{flac.id}") for _ in range(5)])
    assert sorted(r.status_code for r in got) == [200, 404, 404, 404, 404]


async def test_album_zip_only_when_allowed_and_as_often_as_allowed(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession
) -> None:
    flac, _ = _albums(scanned)
    await _turn_on(authed)
    never = await _share(authed, flac.album_id)
    assert never["max_zips"] == 0
    assert (await authed.get(f"{never['path']}/zip")).status_code == 404
    assert "/zip" not in (await authed.get(never["path"])).text

    link = await _share(authed, flac.album_id, max_zips=2)
    page = (await authed.get(link["path"])).text
    assert f'href="{link["token"]}/zip"' in page and "Original files" in page and "2 left" in page

    async def take(ip: str) -> int:
        r = await authed.get(f"{link['path']}/zip", headers={"CF-Connecting-IP": ip})
        if r.status_code == 200:
            assert r.headers["x-krill-transcoded"] == "0"
            assert r.headers["content-disposition"].endswith(".zip")
            with zipfile.ZipFile(io.BytesIO(r.content)) as z:
                assert z.testzip() is None
                tracks = [t for t in scanned.values() if t.album_id == flac.album_id]
                assert sorted(i.file_size for i in z.infolist()) == sorted(
                    t.file_size or 0 for t in tracks
                )
        return r.status_code

    assert await take("203.0.113.1") == 200
    assert await take("203.0.113.1") == 200  # tried again: counted once
    assert await take("203.0.113.2") == 200
    assert await take("203.0.113.3") == 404
    listed = (await authed.get("/api/share/links")).json()[0]
    assert (listed["zips"], listed["max_zips"], listed["plays"]) == (2, 2, 0)
    # The rest of the link still works, and the page says why the button is gone.
    page = (await authed.get(link["path"])).text
    assert "/zip" not in page and "as often as allowed" in page
    # Later, even the first visitor needs a download that is left.
    for use in (await db.execute(select(ShareLinkUse).where(ShareLinkUse.zip))).scalars():
        use.at -= timedelta(minutes=11)
    await db.commit()
    assert await take("203.0.113.1") == 404

    free = await _share(authed, flac.album_id, max_zips=None)
    assert free["max_zips"] is None
    assert (await authed.get(f"{free['path']}/zip")).status_code == 200
    assert (await authed.post(f"/api/share/links/{free['id']}/revoke")).status_code == 204
    assert (await authed.get(f"{free['path']}/zip")).status_code == 404


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
async def test_zip_of_a_transcoded_link_never_holds_the_originals(
    authed: AsyncClient,
    scanned: dict[str, Track],
    db: AsyncSession,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(transcode, "cache_dir", lambda: tmp_path / "cache")
    flac, _ = _albums(scanned)
    await settings_service.set_value(db, "transcode.enabled", True)
    await db.commit()
    await _turn_on(authed)
    link = await _share(authed, flac.album_id, max_zips=1, transcode="mp3-192")
    page = (await authed.get(link["path"])).text
    assert "Transcoded · MP3 192 kbps" in page

    async def lane() -> None:
        while True:
            if not await worker.run_once("lane", transcode=True):
                await asyncio.sleep(0.05)

    task = asyncio.create_task(lane())
    try:
        r = await authed.get(f"{link['path']}/zip")
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert (r.status_code, r.headers["x-krill-transcoded"]) == (200, "1")
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert z.testzip() is None
        assert not [n for n in z.namelist() if n.lower().endswith((".flac", ".wav"))]
        made = next(n for n in z.namelist() if Path(flac.relative_path).stem in n)
        assert made.endswith(".mp3")
        assert z.read(made)[:3] == b"ID3"


def test_zip_names_after_a_transcode_do_not_collide() -> None:
    a, b = (
        Track(relative_path=f"a/01{ext}", album="X", album_artist="Y") for ext in (".flac", ".wav")
    )
    mp3 = transcode.Target("mp3", 192)
    assert zips.names([a, b], False, [mp3, mp3]) == ["Y - X/01.mp3", "Y - X/01 (2).mp3"]


@pytest.mark.parametrize(
    ("path", "shown"),
    [
        ("/s/3q2-Vb_secret/t/5", "/s/***/t/5"),
        ("/S/3q2-Vb_secret", "/S/***"),
        ("/s/cast/stream/5?u=1&e=9&s=secret&v=mp3-192", "/s/cast/stream/5?u=1&e=9&s=***&v=mp3-192"),
        ("/api/zip/secret", "/api/zip/***"),
        ("/rest/ping?u=me&t=secret&s=salt&p=enc:secret", "/rest/ping?u=me&t=***&s=***&p=***"),
        ("/api/albums?sort=recent&search=s", "/api/albums?sort=recent&search=s"),
    ],
)
def test_the_access_log_shows_no_tokens(
    client: AsyncClient, path: str, shown: str, caplog: pytest.LogCaptureFixture
) -> None:
    log = logging.getLogger("uvicorn.access")
    with caplog.at_level(logging.INFO, "uvicorn.access"):
        log.addHandler(caplog.handler)
        try:
            log.info('%s - "%s %s HTTP/%s" %d', "127.0.0.1:1", "GET", path, "1.1", 200)
        finally:
            log.removeHandler(caplog.handler)
    assert f'"GET {shown} HTTP/1.1" 200' in caplog.text
    assert "secret" not in caplog.text
