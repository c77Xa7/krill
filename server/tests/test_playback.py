"""Play counts and history (T6.5), lyrics (T6.7) and scrobbling (T6.6)."""

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from httpx import AsyncClient
from mutagen.id3 import ID3, SYLT
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.config import get_settings
from app.library import lyrics, personal, plays
from app.library.models import PersonalMetadata, PlayEvent, ScrobbleAccount, ScrobbleItem, Track
from app.library.reader import read_file
from app.models import Job, User
from app.scrobble import service as scrobble
from tests.conftest import pick
from tests.test_personal import run_queued


def test_play_rules() -> None:
    assert plays.play_threshold(600) == 240  # four minutes
    assert plays.play_threshold(200) == 100  # half
    assert plays.play_threshold(None) == 240
    assert plays.counts_as_play(99, 200)  # within the timing slack
    assert not plays.counts_as_play(90, 200)
    assert plays.counts_as_play(240, 3600)


async def play(authed: AsyncClient, track_id: int, kind: str, seconds: float, **kw: Any) -> Any:
    return await authed.post(
        "/api/plays", json={"track_id": track_id, "kind": kind, "played_seconds": seconds, **kw}
    )


async def test_counts_and_history(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    t = pick(scanned, "flac")
    tid, half = t.id, (t.duration or 0) / 2
    r = await play(authed, tid, "play", half)
    assert r.status_code == 201, r.text
    assert r.json()["play_count"] == 1
    assert (await play(authed, tid, "play", 0.1)).status_code == 422  # too early for a play
    r = await play(authed, tid, "skip", 0.2)
    assert r.json()["skip_count"] == 1
    assert (await play(authed, tid, "skip", half + 1)).status_code == 422  # that was a play
    earlier = datetime(2024, 1, 1, tzinfo=UTC)
    r = await play(authed, tid, "play", half, at=earlier.isoformat(), client="android")
    assert r.json()["play_count"] == 2
    # Database mode (the default for play counts): no file writes, not in the change history.
    db.expire_all()
    pm = (await db.execute(select(PersonalMetadata))).scalar_one()
    assert pm.last_played is not None and pm.last_played > earlier  # the later play wins
    assert not pm.file_pending
    assert (await authed.get("/api/history")).json()["items"] == []
    recent = (await authed.get("/api/plays")).json()["items"]
    assert [p["track"]["id"] for p in recent] == [tid, tid]  # skips are not listed
    assert recent[0]["at"] > recent[1]["at"]
    assert recent[0]["track"]["play_count"] == 2
    assert (await play(authed, 999999, "play", 10)).status_code == 404


async def test_history_pages_by_time_and_stats(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    a, b = pick(scanned, "flac"), pick(scanned, "mp3")
    now = datetime.now(UTC)
    # The last one sent is the oldest: made offline, as on a phone.
    for t, days in ((a, 0), (b, 1), (a, 40), (a, 2)):
        at = (now - timedelta(days=days)).isoformat()
        r = await play(authed, t.id, "play", (t.duration or 0) / 2, at=at)
        assert r.status_code == 201, r.text
    await play(authed, b.id, "skip", 0.1)
    other = User(username="other", password_hash="x")
    db.add(other)
    await db.flush()
    db.add(PlayEvent(user_id=other.id, track_id=b.id, kind="play", at=now, played_seconds=1))
    await db.commit()

    seen: list[dict[str, Any]] = []
    while page := (
        await authed.get(
            "/api/plays", params={"limit": 1, **({"before": seen[-1]["id"]} if seen else {})}
        )
    ).json()["items"]:
        seen += page
    assert [p["track"]["id"] for p in seen] == [a.id, b.id, a.id, a.id]
    assert [p["at"] for p in seen] == sorted((p["at"] for p in seen), reverse=True)

    s = (await authed.get("/api/plays/stats")).json()
    assert (s["plays"], s["tracks"]) == (4, 2)  # neither the skip nor the other profile's
    assert s["seconds"] == pytest.approx(3 * (a.duration or 0) + (b.duration or 0))
    assert [(x["track"]["id"], x["plays"]) for x in s["top_tracks"]] == [(a.id, 3), (b.id, 1)]
    assert sum(x["plays"] for x in s["top_albums"]) == 4
    assert s["top_artists"][0]["plays"] >= 3
    s = (await authed.get("/api/plays/stats", params={"days": 7})).json()
    assert s["plays"] == 3
    assert datetime.fromisoformat(s["first"]) > now - timedelta(days=3)


async def test_file_writes_are_batched(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], music: Path
) -> None:
    await personal.set_modes(db, {"play_count": "both", "last_played": "file"})
    await db.commit()
    t = pick(scanned, "mp3")
    tid, rel, half = t.id, t.relative_path, (t.duration or 0) / 2
    before = (music / rel).stat().st_mtime_ns
    for _ in range(3):
        assert (await play(authed, tid, "play", half)).status_code == 201
    await run_queued(db)
    # Plays alone never touch the file.
    assert (music / rel).stat().st_mtime_ns == before
    db.expire_all()
    pm = (await db.execute(select(PersonalMetadata))).scalar_one()
    assert pm.play_count == 3 and pm.file_pending

    # Read-only mode: the flush waits.
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    job = await plays.flush_tick(db)
    assert job is not None
    await run_queued(db)
    assert (music / rel).stat().st_mtime_ns == before
    assert await plays.flush_tick(db) is None  # not again within ten minutes

    await settings_service.set_value(db, "library.read_only", False)
    await db.commit()
    later = datetime.now(UTC) + timedelta(minutes=11)
    assert await plays.flush_tick(db, later) is not None
    jobs = await run_queued(db)
    assert jobs[-1].type == "personal_flush" and jobs[-1].result == {"written": 1, "failed": []}
    tags = read_file(music / rel).tags
    assert tags["play_count"] == ["3"] and "last_played" in tags
    db.expire_all()
    pm = (await db.execute(select(PersonalMetadata))).scalar_one()
    assert not pm.file_pending
    assert await plays.flush_tick(db, later + timedelta(minutes=30)) is None  # nothing pending


# --- lyrics ----------------------------------------------------------------------------------


def test_parse_lrc() -> None:
    text = "[ar:Someone]\n[offset:+500]\n[00:01.50]One\n[00:03.2][00:10.00]Two <00:03.50>words\n"
    lines = lyrics.parse_lrc(text)
    assert lines is not None
    assert [(x.time_ms, x.text) for x in lines] == [
        (1000, "One"),
        (2700, "Two words"),
        (9500, "Two words"),
    ]
    assert lyrics.parse_lrc("Just words\nno times") is None


async def test_lyrics_sources(authed: AsyncClient, scanned: dict[str, Track], music: Path) -> None:
    with_text = next(t for t in scanned.values() if "lyrics" in (t.tags or {}))
    r = await authed.get(f"/api/tracks/{with_text.id}/lyrics")
    assert r.status_code == 200
    assert r.json() == {"synced": None, "plain": "Sine, sine, sine", "source": "embedded"}

    flac = pick(scanned, "flac")
    lrc = (music / flac.relative_path).with_suffix(".LRC")
    lrc.write_text("[00:00.00]First\n[00:01.25]Second\n", encoding="utf-8")
    r = (await authed.get(f"/api/tracks/{flac.id}/lyrics")).json()
    assert r["source"] == "sidecar"
    assert r["synced"] == [{"time_ms": 0, "text": "First"}, {"time_ms": 1250, "text": "Second"}]

    mp3 = next(t for _, t in sorted(scanned.items()) if t.format == "mp3" and t.id != with_text.id)
    tags = ID3(music / mp3.relative_path)
    tags.add(SYLT(encoding=3, lang="eng", format=2, type=1, text=[("Hello", 0), ("Again", 800)]))
    tags.save()
    r = (await authed.get(f"/api/tracks/{mp3.id}/lyrics")).json()
    assert r["synced"] == [{"time_ms": 0, "text": "Hello"}, {"time_ms": 800, "text": "Again"}]

    none = next(
        t
        for t in scanned.values()
        if "lyrics" not in (t.tags or {}) and t.id not in (flac.id, mp3.id)
    )
    assert (await authed.get(f"/api/tracks/{none.id}/lyrics")).status_code == 404


# --- scrobbling ------------------------------------------------------------------------------


class FakeServices:
    def __init__(self) -> None:
        self.online = True
        self.listens: list[dict[str, Any]] = []
        self.lastfm: list[dict[str, list[str]]] = []
        self.lb_status = 200

    def handler(self, request: httpx.Request) -> httpx.Response:
        if not self.online:
            raise httpx.ConnectError("offline", request=request)
        url = str(request.url)
        if "validate-token" in url:
            ok = request.headers["Authorization"] == "Token good-token-123"
            return httpx.Response(200, json={"valid": ok, "user_name": "me" if ok else None})
        if "submit-listens" in url:
            if self.lb_status != 200:
                return httpx.Response(self.lb_status, json={"error": "nope"})
            self.listens.append(json.loads(request.content))
            return httpx.Response(200, json={"status": "ok"})
        if "audioscrobbler" in url:
            params = (
                parse_qs(request.content.decode())
                if request.method == "POST"
                else {k: [v] for k, v in request.url.params.items()}
            )
            method = params["method"][0]
            if method == "auth.getToken":
                return httpx.Response(200, json={"token": "tok12345"})
            if method == "auth.getSession":
                return httpx.Response(200, json={"session": {"key": "sk-1", "name": "lf"}})
            self.lastfm.append(params)
            return httpx.Response(200, json={"scrobbles": {"@attr": {"accepted": 1}}})
        return httpx.Response(404)


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> FakeServices:
    fake = FakeServices()
    factory: Callable[[], httpx.AsyncBaseTransport] = lambda: httpx.MockTransport(fake.handler)  # noqa: E731
    monkeypatch.setattr(scrobble, "transport_factory", factory)
    monkeypatch.setattr(get_settings(), "lastfm_api_key", "key")
    monkeypatch.setattr(get_settings(), "lastfm_api_secret", "secret")
    monkeypatch.setattr(scrobble, "MIN_SECONDS", 1)  # the test clips are 3 seconds long
    return fake


async def test_scrobbling(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], services: FakeServices
) -> None:
    status = (await authed.get("/api/scrobble")).json()
    assert status["lastfm_available"] is True
    assert [a["linked"] for a in status["accounts"]] == [False, False]
    t = pick(scanned, "flac")
    tid, title, half = t.id, t.title, (t.duration or 0) / 2
    # Nothing is queued while no account is linked.
    assert (await play(authed, tid, "play", half)).json()["scrobbles_queued"] == 0

    bad = await authed.put("/api/scrobble/listenbrainz", json={"token": "wrong-token"})
    assert bad.status_code == 409
    r = await authed.put("/api/scrobble/listenbrainz", json={"token": "good-token-123"})
    assert r.json()["accounts"][0] == {
        "service": "listenbrainz", "linked": True, "enabled": True, "username": "me",
        "pending": 0, "failed": 0, "last_error": None,
    }  # fmt: skip
    assert "good-token" not in r.text
    start = (await authed.post("/api/scrobble/lastfm/start")).json()
    assert start["url"].endswith("api_key=key&token=tok12345")
    r = await authed.post("/api/scrobble/lastfm/complete", json={"token": start["token"]})
    assert r.json()["accounts"][1]["username"] == "lf" and "sk-1" not in r.text

    # Offline: the listens wait and are retried later.
    services.online = False
    assert (await play(authed, tid, "play", half)).json()["scrobbles_queued"] == 2
    await run_queued(db)
    db.expire_all()
    items = list((await db.execute(select(ScrobbleItem))).scalars())
    assert {i.status for i in items} == {"pending"} and all(i.attempts == 1 for i in items)
    assert await scrobble.tick(db) is None  # not due yet

    services.online = True
    later = datetime.now(UTC) + timedelta(minutes=3)
    assert await scrobble.tick(db, later) is not None
    await db.execute(
        ScrobbleItem.__table__.update().values(next_attempt_at=datetime.now(UTC))  # type: ignore[attr-defined]
    )
    await db.commit()
    jobs = await run_queued(db)
    assert jobs[-1].type == "scrobble_send" and (jobs[-1].result or {}).get("sent") == 2
    listen = services.listens[0]["payload"][0]
    assert listen["track_metadata"]["track_name"] == title
    sent = services.lastfm[0]
    assert sent["track[0]"] == [title] and sent["sk"] == ["sk-1"]
    keyed = {k: v[0] for k, v in sent.items() if k not in ("api_sig", "format")}
    assert sent["api_sig"][0] == scrobble.lastfm_sign(keyed, "secret")

    # A rejected token disables the account; its listens wait for it to be linked again.
    services.lb_status = 401
    await play(authed, tid, "play", half)
    await run_queued(db)
    db.expire_all()
    lb = (
        await db.execute(select(ScrobbleAccount).where(ScrobbleAccount.service == "listenbrainz"))
    ).scalar_one()
    assert not lb.enabled
    status = (await authed.get("/api/scrobble")).json()["accounts"][0]
    assert status["pending"] == 1 and "rejected" in status["last_error"]
    services.lb_status = 200
    await authed.put("/api/scrobble/listenbrainz", json={"token": "good-token-123"})
    await run_queued(db)
    assert (await authed.get("/api/scrobble")).json()["accounts"][0]["pending"] == 0
    assert len(services.listens) == 2

    # Unlinking drops what is still waiting.
    r = await authed.delete("/api/scrobble/lastfm")
    assert r.json()["accounts"][1]["linked"] is False
    assert (await db.execute(select(PlayEvent))).scalars().all()
    assert (await db.execute(select(Job).where(Job.status == "failed"))).scalars().all() == []
