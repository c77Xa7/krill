"""Transcoding (M9): policy resolution, the ffmpeg pipeline and cache, visibility, Subsonic."""

import asyncio
import itertools
import json
import os
import shutil
import subprocess
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import worker
from app.library.models import Track
from app.models import Job
from app.transcode import service
from app.transcode.policy import Target, resolve, resolve_subsonic
from tests.conftest import pick
from tests.test_subsonic import creds  # noqa: F401  (fixture)

# --- T9.1 policy resolution ------------------------------------------------------------------

T160 = Target("opus", 160)
# (format, codec, bitrate in bit/s) -> worth transcoding to 160 kbps?
SOURCES: list[tuple[str, str | None, int | None, bool]] = [
    ("flac", "flac", 900_000, True),  # lossless: always
    ("wav", "pcm_s16le", 1_411_000, True),
    ("m4a", "alac", 800_000, True),  # ALAC in MP4 is lossless too
    ("mp3", "mp3", 320_000, True),  # lossy above the target
    ("mp3", "mp3", 160_000, False),  # lossy at the target: never
    ("m4a", "aac", 128_000, False),  # lossy below the target: never
    ("opus", "opus", 64_000, False),
    ("ogg", "vorbis", None, False),  # unknown lossy bitrate: keep the original
]


@pytest.mark.parametrize(
    ("enabled", "policy", "metered", "source"),
    list(itertools.product([False, True], ["never", "mobile", "always"], [False, True], SOURCES)),
)
def test_policy_every_combination(
    enabled: bool, policy: Any, metered: bool, source: tuple[str, str | None, int | None, bool]
) -> None:
    fmt, codec, bitrate, worth = source
    wants = enabled and (policy == "always" or (policy == "mobile" and metered))
    got = resolve(
        enabled=enabled,
        policy=policy,
        metered=metered,
        fmt=fmt,
        codec=codec,
        bitrate=bitrate,
        target=T160,
    )
    assert got == (T160 if wants and worth else None)


@pytest.mark.parametrize(
    ("enabled", "fmt_param", "max_bitrate", "source", "expected"),
    [
        (False, "mp3", 128, "flac", None),  # switched off: original, whatever was asked
        (True, None, 0, "flac", None),  # nothing asked: original
        (True, "raw", 128, "flac", None),  # raw means the original
        (True, "mp3", 0, "flac", Target("mp3", 160)),  # format only: server's default bitrate
        (True, None, 128, "flac", Target("opus", 128)),  # limit only: server's default format
        (True, "m4a", 192, "flac", Target("aac", 192)),
        (True, "opus", 96, "flac", Target("opus", 96)),
        (True, "flac", 0, "flac", None),  # a format Krill cannot make, no limit: original
        (True, "wav", 128, "flac", Target("opus", 128)),  # ... with a limit: default format
        (True, "mp3", 10, "flac", Target("mp3", 32)),  # clamped to 32-320
        (True, "mp3", 1000, "flac", Target("mp3", 320)),
        (True, "mp3", 128, "mp3-320", Target("mp3", 128)),  # lossy above the limit
        (True, "mp3", 320, "mp3-128", None),  # lossy at or below: never
        (True, "opus", 128, "mp3-128", None),
    ],
)
def test_subsonic_resolution(
    enabled: bool, fmt_param: str | None, max_bitrate: int, source: str, expected: Target | None
) -> None:
    fmt, codec, bitrate = {
        "flac": ("flac", "flac", 900_000),
        "mp3-320": ("mp3", "mp3", 320_000),
        "mp3-128": ("mp3", "mp3", 128_000),
    }[source]
    got = resolve_subsonic(
        enabled=enabled,
        format_param=fmt_param,
        max_bitrate=max_bitrate,
        default=T160,
        fmt=fmt,
        codec=codec,
        bitrate=bitrate,
    )
    assert got == expected


def test_variant_round_trip() -> None:
    assert Target.parse(T160.variant) == T160
    for bad in ("", "flac-160", "opus-", "opus-abc", "opus-5000", "opus-1"):
        assert Target.parse(bad) is None


# --- T9.2 pipeline and cache -----------------------------------------------------------------


@pytest.fixture
def cache(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    d = tmp_path / "transcode"
    monkeypatch.setattr(service, "cache_dir", lambda: d)
    return d


@pytest.fixture
async def lanes() -> AsyncIterator[None]:
    """Two transcode lanes, as the worker runs them (one per CPU core there)."""

    async def lane(n: int) -> None:
        while True:
            if not await worker.run_once(f"lane-{n}", transcode=True):
                await asyncio.sleep(0.05)

    tasks = [asyncio.create_task(lane(n)) for n in range(2)]
    yield
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def enable(db: AsyncSession, **values: Any) -> None:
    await settings_service.set_value(db, "transcode.enabled", True)
    for k, v in values.items():
        await settings_service.set_value(db, f"transcode.{k}", v)
    await db.commit()


def probe(data: bytes, tmp: Path) -> dict[str, Any]:
    f = tmp / "probe.bin"
    f.write_bytes(data)
    ffprobe = shutil.which("ffprobe")
    assert ffprobe
    out = subprocess.run(  # noqa: S603 (fixed arguments)
        [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(f)],
        capture_output=True,
        check=True,
    )
    return json.loads(out.stdout)


def anon(authed: AsyncClient) -> AsyncClient:
    return AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]


ALWAYS = {"policy": "always"}


async def test_off_by_default(authed: AsyncClient, scanned: dict[str, Track], cache: Path) -> None:
    t = pick(scanned, "flac")
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=ALWAYS)).json()
    assert info["source"]["transcoded"] is False
    assert "&v=" not in info["url"]
    r = await anon(authed).get(info["url"])
    assert r.headers["x-krill-transcoded"] == "0" and len(r.content) == t.file_size
    assert not cache.exists()
    s = (await authed.get("/api/transcode/settings")).json()
    assert s == {"enabled": False, "format": "opus", "bitrate": 160, "cache_limit_mb": 2048}


@pytest.mark.parametrize(
    ("fmt", "media", "codec"),
    [("opus", "audio/ogg", "opus"), ("aac", "audio/mp4", "aac"), ("mp3", "audio/mpeg", "mp3")],
)
async def test_transcoded_stream(
    authed: AsyncClient,
    scanned: dict[str, Track],
    db: AsyncSession,
    cache: Path,
    lanes: None,
    tmp_path: Path,
    fmt: str,
    media: str,
    codec: str,
) -> None:
    await enable(db)
    t = pick(scanned, "flac")
    prefs = {"policy": "always", "format": fmt, "bitrate": 128}
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=prefs)).json()
    src = info["source"]
    assert src["transcoded"] is True
    assert (
        src["label"] == f"Transcoded · FLAC → {fmt.upper() if fmt != 'opus' else 'Opus'} 128 kbps"
    )
    assert src["bitrate"] == 128_000 and src["codec"] == fmt
    assert f"&v={fmt}-128" in info["url"]
    client = anon(authed)
    r = await client.get(info["url"])
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == media
    assert r.headers["x-krill-transcoded"] == "1"
    assert r.headers["x-krill-format"] == fmt
    assert r.headers["x-krill-bitrate"] == "128"
    assert r.headers["x-krill-source-format"] == "flac"
    meta = probe(r.content, tmp_path)
    assert meta["streams"][0]["codec_name"] == codec
    assert abs(float(meta["format"]["duration"]) - (t.duration or 0)) < 0.2
    # Seeking: range requests on the cached file.
    size = len(r.content)
    part = await client.get(info["url"], headers={"Range": "bytes=100-199"})
    assert part.status_code == 206 and part.content == r.content[100:200]
    assert part.headers["content-range"] == f"bytes 100-199/{size}"
    # Download: an attachment named for the transcode, labelled the same way.
    dl = await client.get(info["url"] + "&dl=1")
    ext = {"opus": "opus", "aac": "m4a", "mp3": "mp3"}[fmt]
    assert "attachment" in dl.headers["content-disposition"]
    assert f".{ext}" in dl.headers["content-disposition"]
    assert dl.headers["x-krill-transcoded"] == "1"
    # The file stays in the cache; the next request uses it without a new job.
    assert len(list(cache.glob(f"*.{ext}"))) == 1
    jobs = await db.scalar(select(func.count()).select_from(Job).where(Job.type == "transcode"))
    assert jobs == 1


async def test_variant_is_signed(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    await enable(db)
    t = pick(scanned, "flac")
    url = (await authed.post(f"/api/tracks/{t.id}/stream", json=ALWAYS)).json()["url"]
    client = anon(authed)
    assert (await client.get(url.replace("v=opus-160", "v=opus-320"))).status_code == 403
    assert (await client.get(url.replace("&v=opus-160", ""))).status_code == 403
    plain = (await authed.post(f"/api/tracks/{t.id}/stream")).json()["url"]
    assert (await client.get(plain + "&v=opus-160")).status_code == 403


async def test_lossy_at_or_below_target_is_original(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    await enable(db)
    t = pick(scanned, "mp3")  # 128 kbps in the test library
    for kbps in (128, 160, 320):
        prefs = {"policy": "always", "bitrate": kbps}
        info = (await authed.post(f"/api/tracks/{t.id}/stream", json=prefs)).json()
        assert info["source"]["transcoded"] is False
        assert info["source"]["label"] == "Original · MP3 128 kbps"
    prefs = {"policy": "always", "bitrate": 96}
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=prefs)).json()
    assert info["source"]["label"] == "Transcoded · MP3 → Opus 96 kbps"
    # The mobile-data policy only transcodes on mobile data.
    for metered, expected in ((False, False), (True, True)):
        prefs = {"policy": "mobile", "metered": metered}
        flac = pick(scanned, "flac")
        info = (await authed.post(f"/api/tracks/{flac.id}/stream", json=prefs)).json()
        assert info["source"]["transcoded"] is expected


async def test_concurrent_requests_share_one_transcode(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    await enable(db)
    t = pick(scanned, "flac")
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=ALWAYS)).json()
    client = anon(authed)
    # Five players fetch the same transcode before any worker has run it.
    fetches = [asyncio.create_task(client.get(info["url"])) for _ in range(5)]
    await asyncio.sleep(0.5)
    jobs = (await db.execute(select(Job).where(Job.type == "transcode"))).scalars().all()
    assert len(jobs) == 1 and jobs[0].status == "queued"
    # Status lists it as active while it waits.
    active = (await authed.get("/api/transcode/status")).json()["active"]
    assert [a["track_id"] for a in active] == [t.id]
    assert active[0]["label"] == "Transcoded · FLAC → Opus 160 kbps"
    assert await worker.run_once("w", transcode=True)
    assert not await worker.run_once("w", transcode=True)
    bodies = {(await f).content for f in fetches}
    assert len(bodies) == 1 and len(next(iter(bodies))) > 0
    assert (await authed.get("/api/transcode/status")).json()["active"] == []


async def test_transcodes_wait_for_their_own_lane(
    scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    """The main worker loop never runs transcodes, and transcode lanes run nothing else."""
    await enable(db)
    while await worker.run_once("main"):  # what the scan queued (hashing)
        pass
    t = pick(scanned, "flac")
    await service.request(db, t, T160)
    assert not await worker.run_once("main")
    assert await worker.run_once("lane", transcode=True)
    assert service.cache_path(t, T160).is_file()


async def test_cache_limit_and_lru_eviction(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    await enable(db)
    flacs = sorted((t for t in scanned.values() if t.format == "flac"), key=lambda t: t.id)[:3]
    assert len(flacs) == 3
    paths = []
    for t in flacs:
        await service.request(db, t, T160)
        assert await worker.run_once("w", transcode=True)
        paths.append(service.cache_path(t, T160))
    files, size = service.usage()
    assert files == 3 and size == sum(p.stat().st_size for p in paths)
    # Using the first one makes the second the least recently used.
    for i, p in enumerate(paths):
        os.utime(p, (1000 + i, 1000 + i))
    assert service.cached(paths[0])
    limit = size - paths[1].stat().st_size
    assert service.evict(limit) == 1
    assert paths[0].is_file() and not paths[1].is_file() and paths[2].is_file()
    # A limit below one file keeps only the newest transcode, never the one just made.
    assert service.evict(1, keep=paths[2]) == 1
    assert [p.is_file() for p in paths] == [False, False, True]
    # The job applies the configured limit after each transcode.
    await settings_service.set_value(db, "transcode.cache_limit_mb", 100)
    await db.commit()
    await service.request(db, flacs[0], Target("mp3", 320))
    assert await worker.run_once("w", transcode=True)
    status = (await authed.get("/api/transcode/status")).json()
    assert status["cache_limit_bytes"] == 100 * 1024 * 1024
    assert status["cache_files"] == 2 and status["cache_bytes"] <= status["cache_limit_bytes"]


async def test_failed_transcode_is_an_error_not_a_silent_original(
    authed: AsyncClient,
    scanned: dict[str, Track],
    db: AsyncSession,
    cache: Path,
    lanes: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await enable(db)
    monkeypatch.setattr(
        service, "ffmpeg_args", lambda src, dest, target: ["ffmpeg", "-v", "error", "-i", "nope"]
    )
    t = pick(scanned, "flac")
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=ALWAYS)).json()
    r = await anon(authed).get(info["url"])
    assert r.status_code == 503 and "Transcoding failed" in r.json()["detail"]


async def test_switched_off_after_the_link_was_made(
    authed: AsyncClient, scanned: dict[str, Track], db: AsyncSession, cache: Path
) -> None:
    await enable(db)
    t = pick(scanned, "flac")
    info = (await authed.post(f"/api/tracks/{t.id}/stream", json=ALWAYS)).json()
    await settings_service.set_value(db, "transcode.enabled", False)
    await db.commit()
    r = await anon(authed).get(info["url"])
    assert r.headers["x-krill-transcoded"] == "0" and len(r.content) == t.file_size


async def test_settings_and_decisions(
    authed: AsyncClient, scanned: dict[str, Track], cache: Path
) -> None:
    body = {"enabled": True, "format": "aac", "bitrate": 192, "cache_limit_mb": 500}
    assert (await authed.put("/api/transcode/settings", json=body)).json() == body
    assert (await authed.get("/api/transcode/settings")).json() == body
    bad = {**body, "format": "flac"}
    assert (await authed.put("/api/transcode/settings", json=bad)).status_code == 422
    assert (
        await authed.put("/api/transcode/settings", json={**body, "bitrate": 100})
    ).status_code == 422

    flac, mp3 = pick(scanned, "flac"), pick(scanned, "mp3")
    req = {"track_ids": [flac.id, mp3.id], "prefs": {"policy": "always"}}
    got = {
        d["track_id"]: d for d in (await authed.post("/api/transcode/decisions", json=req)).json()
    }
    assert got[flac.id]["transcoded"] is True
    assert got[flac.id]["label"] == "Transcoded · FLAC → AAC 192 kbps"
    assert got[mp3.id] == {
        "track_id": mp3.id,
        "transcoded": False,
        "label": "Original · MP3 128 kbps",
    }
    # Decisions start nothing.
    assert (await authed.get("/api/transcode/status")).json()["active"] == []
    req["prefs"] = {"policy": "never"}
    got_never = (await authed.post("/api/transcode/decisions", json=req)).json()
    assert not any(d["transcoded"] for d in got_never)


# --- T9.4 Subsonic ---------------------------------------------------------------------------


async def test_subsonic_honours_bitrate_and_format_when_enabled(
    authed: AsyncClient,
    creds: dict[str, str],  # noqa: F811
    scanned: dict[str, Track],
    db: AsyncSession,
    cache: Path,
    lanes: None,
    tmp_path: Path,
) -> None:
    flac, mp3 = pick(scanned, "flac"), pick(scanned, "mp3")

    async def stream(t: Track, **params: Any) -> Any:
        r = await authed.get("/rest/stream", params={**creds, "id": f"tr-{t.id}", **params})
        assert r.status_code == 200
        return r

    # Disabled: the original, whatever was asked.
    r = await stream(flac, maxBitRate=128, format="mp3")
    assert r.headers["x-krill-transcoded"] == "0" and len(r.content) == flac.file_size

    await enable(db)
    r = await stream(flac, maxBitRate=128, format="mp3")
    assert r.headers["content-type"] == "audio/mpeg"
    assert r.headers["x-krill-transcoded"] == "1" and r.headers["x-krill-bitrate"] == "128"
    meta = probe(r.content, tmp_path)
    assert meta["streams"][0]["codec_name"] == "mp3"
    assert abs(int(meta["format"]["bit_rate"]) - 128_000) < 16_000
    r = await stream(flac, maxBitRate=96)  # limit only: the server's default format
    assert r.headers["x-krill-format"] == "opus" and r.headers["x-krill-bitrate"] == "96"
    part = await authed.get(
        "/rest/stream",
        params={**creds, "id": f"tr-{flac.id}", "maxBitRate": 96},
        headers={"Range": "bytes=0-9"},
    )
    assert part.status_code == 206 and part.content == r.content[:10]
    # Raw, no limit, or a lossy file already at or below the limit: the original.
    for t, params in (
        (flac, {"format": "raw", "maxBitRate": 96}),
        (flac, {}),
        (mp3, {"maxBitRate": 160}),
    ):
        r = await stream(t, **params)
        assert r.headers["x-krill-transcoded"] == "0" and len(r.content) == t.file_size
    # Downloads are always the original.
    r = await authed.get(
        "/rest/download", params={**creds, "id": f"tr-{flac.id}", "maxBitRate": 96}
    )
    assert r.headers["x-krill-transcoded"] == "0" and len(r.content) == flac.file_size
