import io
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import update

from app import cli
from app import db as app_db
from app.auth.security import LoginRateLimiter
from app.auth.service import setup_code
from app.db import get_sessionmaker
from app.models import AuthToken

OWNER = {"username": "owner", "password": "correct horse battery"}


async def _setup(client: AsyncClient) -> str:
    r = await client.post("/api/auth/setup", json={**OWNER, "setup_code": setup_code()})
    assert r.status_code == 201, r.text
    return r.json()["token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_setup_only_works_once(client: AsyncClient) -> None:
    assert (await client.get("/api/auth/status")).json()["setup_required"] is True
    token = await _setup(client)
    assert (await client.get("/api/auth/status")).json()["setup_required"] is False
    me = await client.get("/api/auth/me", headers=_auth(token))
    assert me.json()["username"] == "owner"

    again = await client.post(
        "/api/auth/setup", json={"username": "other", "password": "x" * 12, "setup_code": "x"}
    )
    assert again.status_code == 409


def test_the_cli_shows_the_setup_code(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["setup-code"]) == 0
    assert capsys.readouterr().out.strip() == setup_code()


async def test_the_server_id_stays_the_same(client: AsyncClient) -> None:
    first = (await client.get("/api/auth/status")).json()["server_id"]
    await _setup(client)
    assert len(first) == 32
    assert (await client.get("/api/auth/status")).json()["server_id"] == first


async def test_setup_rejects_short_password(client: AsyncClient) -> None:
    r = await client.post(
        "/api/auth/setup",
        json={"username": "owner", "password": "short", "setup_code": setup_code()},
    )
    assert r.status_code == 422


async def test_login_and_logout(client: AsyncClient) -> None:
    await _setup(client)
    bad = await client.post("/api/auth/login", json={**OWNER, "password": "wrong password"})
    assert bad.status_code == 401

    r = await client.post("/api/auth/login", json={**OWNER, "username": " Owner "})
    assert r.status_code == 200
    token = r.json()["token"]
    assert (await client.get("/api/auth/me", headers=_auth(token))).status_code == 200

    assert (await client.post("/api/auth/logout", headers=_auth(token))).status_code == 204
    assert (await client.get("/api/auth/me", headers=_auth(token))).status_code == 401


async def test_requests_without_token_are_rejected(client: AsyncClient) -> None:
    assert (await client.get("/api/auth/me")).status_code == 401
    assert (await client.get("/api/auth/me", headers=_auth("nope"))).status_code == 401


async def test_expired_session_token_is_rejected(client: AsyncClient) -> None:
    token = await _setup(client)
    async with get_sessionmaker()() as s:
        await s.execute(
            update(AuthToken).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
        await s.commit()
    assert (await client.get("/api/auth/me", headers=_auth(token))).status_code == 401


async def test_login_rate_limit(client: AsyncClient) -> None:
    await _setup(client)
    client.app.state.login_limiter = LoginRateLimiter(max_attempts=3, window_seconds=60)  # type: ignore[attr-defined]
    for _ in range(3):
        r = await client.post("/api/auth/login", json={**OWNER, "password": "wrong password"})
        assert r.status_code == 401
    blocked = await client.post("/api/auth/login", json=OWNER)
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0


def test_rate_limiter_window_expires() -> None:
    now = [0.0]
    limiter = LoginRateLimiter(2, 10, clock=lambda: now[0])
    limiter.record_failure("ip")
    limiter.record_failure("ip")
    assert limiter.retry_after("ip") > 0
    now[0] = 10.5
    assert limiter.retry_after("ip") == 0


async def test_device_tokens_are_long_lived_and_revocable(client: AsyncClient) -> None:
    session = await _setup(client)
    r = await client.post("/api/auth/device-tokens", json={"name": "Pixel"}, headers=_auth(session))
    assert r.status_code == 201
    device = r.json()
    assert (await client.get("/api/auth/me", headers=_auth(device["token"]))).status_code == 200

    listed = (await client.get("/api/auth/device-tokens", headers=_auth(session))).json()
    assert [t["name"] for t in listed] == ["Pixel"]
    assert "token" not in listed[0]

    rv = await client.delete(f"/api/auth/device-tokens/{device['id']}", headers=_auth(session))
    assert rv.status_code == 204
    assert (await client.get("/api/auth/me", headers=_auth(device["token"]))).status_code == 401


def _run_cli(monkeypatch: pytest.MonkeyPatch, args: list[str], stdin: str) -> int:
    # The CLI calls asyncio.run on a fresh loop, so it must not reuse the test loop's pool.
    app_db.get_engine.cache_clear()
    app_db.get_sessionmaker.cache_clear()
    monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    try:
        return cli.main(args)
    finally:
        app_db.get_engine.cache_clear()
        app_db.get_sessionmaker.cache_clear()


async def test_reset_password_cli(client: AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    old_token = await _setup(client)
    import asyncio

    loop = asyncio.get_running_loop()
    code = await loop.run_in_executor(
        None,
        _run_cli,
        monkeypatch,
        ["reset-password", "owner", "--password-stdin"],
        "new password 123\n",
    )
    assert code == 0
    assert (await client.get("/api/auth/me", headers=_auth(old_token))).status_code == 401
    ok = await client.post(
        "/api/auth/login", json={"username": "owner", "password": "new password 123"}
    )
    assert ok.status_code == 200

    missing = await loop.run_in_executor(
        None,
        _run_cli,
        monkeypatch,
        ["reset-password", "nobody", "--password-stdin"],
        "whatever123\n",
    )
    assert missing == 1
