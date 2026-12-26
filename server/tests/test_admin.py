"""Observability (T13.6, T13.4): job errors and log errors on the admin page, storage use,
rotating log files and slow-query logging."""

import json
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app import admin
from app import db as app_db
from app.jobs import queue, worker
from app.jobs.context import JobContext
from app.jobs.handlers import HANDLERS, get_handler
from app.library.models import Track
from app.logging import JsonFormatter, log_dir, setup_logging
from tests.conftest import TEST_DATABASE_URL


async def test_admin_needs_sign_in(client: AsyncClient) -> None:
    for path in ("/api/admin/jobs", "/api/admin/logs", "/api/admin/storage"):
        assert (await client.get(path)).status_code == 401
    assert (await client.post("/api/client-log", json={})).status_code == 401


async def test_errors_from_any_job_are_visible(
    authed: AsyncClient, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def boom(ctx: JobContext) -> dict[str, Any] | None:
        raise RuntimeError("disk on fire")

    get_handler("ping")  # load the registry before patching it
    monkeypatch.setitem(HANDLERS, "boom", boom)
    failing = await queue.enqueue(db, "boom", max_attempts=1)
    ok = await queue.enqueue(db, "ping")
    await db.commit()
    failing_id, ok_id = failing.id, ok.id
    assert await worker.run_once("w") and await worker.run_once("w")

    r = (await authed.get("/api/admin/jobs")).json()
    assert r["counts"] == {"failed": 1, "done": 1}
    assert [j["id"] for j in r["jobs"]] == [ok_id, failing_id]
    errors = (await authed.get("/api/admin/jobs", params={"with_error": True})).json()["jobs"]
    assert [(j["id"], j["type"], j["status"], j["error"], j["attempts"]) for j in errors] == [
        (failing_id, "boom", "failed", "RuntimeError: disk on fire", 1)
    ]
    failed = (await authed.get("/api/admin/jobs", params={"status": "failed"})).json()["jobs"]
    assert [j["id"] for j in failed] == [failing_id]
    assert (await authed.get("/api/admin/jobs", params={"status": "nope"})).status_code == 422

    # The traceback is in the log file, and the admin page shows it with the job.
    logs = (await authed.get("/api/admin/logs", params={"level": "error"})).json()
    entry = next(e for e in logs if e["job_id"] == failing_id)
    assert entry["level"] == "ERROR" and entry["message"] == "job failed"
    assert entry["service"] == "api" and "disk on fire" in entry["detail"]
    assert all(e["level"] in ("ERROR", "CRITICAL") for e in logs)


def test_log_files_rotate_and_unreadable_lines_are_skipped(tmp_path: Path) -> None:
    handlers = [h for h in logging.getLogger().handlers if isinstance(h, RotatingFileHandler)]
    assert handlers and handlers[0].maxBytes == 10 * 1024 * 1024 and handlers[0].backupCount == 5
    assert Path(handlers[0].baseFilename).parent == log_dir()

    rec = logging.makeLogRecord(
        {"levelno": 40, "levelname": "ERROR", "name": "krill.x", "msg": "bad", "job_id": 3}
    )
    (tmp_path / "worker.log").write_text(
        "not json\n" + JsonFormatter().format(rec) + "\n", encoding="utf-8"
    )
    rec.levelname = "INFO"
    (tmp_path / "worker.log.1").write_text(JsonFormatter().format(rec) + "\n", encoding="utf-8")
    entries = admin.read_log_entries(tmp_path, 30, 10)
    assert [(e.service, e.message, e.job_id) for e in entries] == [("worker", "bad", 3)]


def test_requests_are_kept_in_a_file_without_health_checks_or_secrets() -> None:
    setup_logging()
    setup_logging()  # again: still one file, one line each
    access = logging.getLogger("uvicorn.access")
    file = log_dir() / "access.log"
    before = len(file.read_text("utf-8").splitlines())
    line = '%s - "%s %s HTTP/%s" %d'
    level = access.level
    access.setLevel(logging.INFO)
    try:
        access.info(line, "127.0.0.1:1", "GET", "/api/health", "1.1", 200)
        access.info(line, "10.0.0.2:1", "GET", "/api/stream/5?u=1&e=9&s=secret", "1.1", 206)
    finally:
        access.setLevel(level)
    new = [json.loads(x) for x in file.read_text("utf-8").splitlines()[before:]]
    assert [r["message"] for r in new] == [
        '10.0.0.2:1 - "GET /api/stream/5?u=1&e=9&s=*** HTTP/1.1" 206'
    ]
    assert new[0]["time"]


async def test_the_app_writes_notes_to_the_log(
    authed: AsyncClient, client: AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    note = {
        "client": "android",
        "event": "resume",
        "at": "2026-12-23T08:00:00Z",
        "data": {"away_ms": 600000, "web_ms": 4200, "status": None, "doze": False},
    }
    with caplog.at_level(logging.INFO, "krill.client"):
        assert (await authed.post("/api/client-log", json=note)).status_code == 204
    rec = next(r for r in caplog.records if r.name == "krill.client")
    line = json.loads(JsonFormatter().format(rec))
    assert line["message"] == "android resume" and line["data"] == note["data"]
    assert line["event_at"].startswith("2026-12-23T08:00:00")
    for bad in (
        {"event": "two\nlines"},
        {"data": {"x": "y" * 201}},
        {"data": {"x": {"nested": 1}}},
        {"data": {f"k{i}": 1 for i in range(21)}},
    ):
        assert (await authed.post("/api/client-log", json=note | bad)).status_code == 422


async def test_storage_use(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    covers = log_dir().parent / "covers-test"
    covers.mkdir(exist_ok=True)
    (covers / "a.jpg").write_bytes(b"x" * 100)
    s = (await authed.get("/api/admin/storage")).json()
    assert s["database_bytes"] > 0 and s["tables"]
    assert s["library_tracks"] == len(scanned)
    assert s["library_bytes"] == sum(t.file_size for t in scanned.values())
    assert {"name": "covers-test", "bytes": 100, "files": 1} in s["data"]
    assert s["data_free_bytes"] > 0


async def test_slow_queries_are_logged_without_parameters(
    caplog: pytest.LogCaptureFixture,
) -> None:
    engine = create_async_engine(TEST_DATABASE_URL)
    app_db.log_slow_queries(engine, 20)
    try:
        with caplog.at_level(logging.WARNING, logger="krill.db"):
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
                await conn.execute(
                    text("SELECT pg_sleep(:s), :secret"), {"s": 0.05, "secret": "hunter2"}
                )
    finally:
        await engine.dispose()
    slow = [r for r in caplog.records if r.getMessage() == "slow query"]
    assert len(slow) == 1
    assert "pg_sleep" in slow[0].statement  # type: ignore[attr-defined]
    assert slow[0].ms >= 20  # type: ignore[attr-defined]
    assert "hunter2" not in str(slow[0].__dict__)
