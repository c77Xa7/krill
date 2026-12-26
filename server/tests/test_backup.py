"""Backups (T13.1): nightly dump and change log export, retention, status API, the
pre-migration backup and a real dump/restore round trip (needs pg_dump 17 on PATH)."""

import asyncio
import gzip
import json
import os
import re
import shutil
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

import asyncpg
import pytest
from alembic import command
from alembic.script import ScriptDirectory
from httpx import AsyncClient
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import backup, cli, settings_service
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library.models import ChangeSet, TagChange, Track
from app.models import Job
from tests.conftest import TEST_DATABASE_URL, alembic_config


@pytest.fixture
def folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    d = tmp_path / "backups"
    d.mkdir()
    monkeypatch.setattr(backup, "backup_dir", lambda: d)
    return d


def fake_dump(folder: Path, label: str = "", *, at: str | None = None, **_: object) -> Path:
    f = folder / f"krill-{at or backup.stamp()}{'-' + label if label else ''}.dump"
    f.write_bytes(b"PGDMP fake")
    return f


def _pg_tools() -> bool:
    exe = shutil.which("pg_dump")
    if exe is None or shutil.which("pg_restore") is None or shutil.which("psql") is None:
        return False
    out = subprocess.run([exe, "--version"], capture_output=True, text=True, check=False).stdout  # noqa: S603
    m = re.search(r"(\d+)\.", out)
    return bool(m and int(m.group(1)) >= 17)


def test_prune_keeps_recent_and_the_newest_dump(folder: Path) -> None:
    now = datetime(2026, 12, 5, 3, tzinfo=UTC)
    names = [
        "krill-20261101-030000.dump",
        "krill-20261101-030000-changelog.jsonl.gz",
        "krill-20261201-030000.dump",
        "krill-20261204-030000-pre-migration-6e641f40d89a.dump",
        "krill-20261204-030000-changelog.jsonl.gz",
        "notes.txt",  # not Krill's: never touched
        "krill-latest.dump",
    ]
    for n in names:
        (folder / n).write_bytes(b"x")
    removed = backup.prune(folder, retention_days=3, now=now)
    assert sorted(removed) == [
        "krill-20261101-030000-changelog.jsonl.gz",
        "krill-20261101-030000.dump",
        "krill-20261201-030000.dump",
    ]
    left = sorted(p.name for p in folder.iterdir())
    assert left == sorted(set(names) - set(removed))
    # Everything is old: the newest dump stays anyway.
    assert backup.prune(folder, retention_days=1, now=now + timedelta(days=30)) == [
        "krill-20261204-030000-changelog.jsonl.gz"
    ]
    assert [b.path.name for b in backup.list_backups(folder)] == [
        "krill-20261204-030000-pre-migration-6e641f40d89a.dump"
    ]


async def test_backup_job_dumps_and_exports_the_change_log(
    db: AsyncSession, folder: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(backup, "dump_database", fake_dump)
    track = next(iter(scanned.values()))
    cs = ChangeSet(track_id=track.id, source="user")
    db.add(cs)
    await db.flush()
    db.add(TagChange(change_set_id=cs.id, field="title", old_value=["Old"], new_value=["Ny ü"]))
    await db.commit()
    old = folder / "krill-20200101-030000.dump"
    old.write_bytes(b"x")

    job = await queue.enqueue(db, "backup")
    await db.commit()
    result = await backup.backup_job(JobContext(job.id, {}))

    dump, log = (folder / n for n in result["files"])
    assert dump.suffix == ".dump" and log.name.endswith("-changelog.jsonl.gz")
    assert dump.name.removesuffix(".dump") == log.name.removesuffix("-changelog.jsonl.gz")
    with gzip.open(log, "rt", encoding="utf-8") as f:
        lines = [json.loads(x) for x in f]
    assert lines == [
        {
            "change_set": cs.id,
            "time": lines[0]["time"],
            "source": "user",
            "user_id": None,
            "job_id": None,
            "undone_by": None,
            "track_id": track.id,
            "root_id": track.library_root_id,
            "path": track.relative_path,
            "field": "title",
            "old": ["Old"],
            "new": ["Ny ü"],
        }
    ]
    assert result["removed"] == [old.name] and not old.exists()
    assert not list(folder.glob(".*partial"))


async def test_backup_job_fails_clearly_without_a_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(backup, "backup_dir", lambda: tmp_path / "missing")
    with pytest.raises(JobFailed, match="backup folder"):
        await backup.backup_job(JobContext(1, {}))


async def test_nightly_schedule(db: AsyncSession) -> None:
    hour = 3
    await settings_service.set_value(db, "backup.hour", hour)
    await db.commit()
    first = datetime(2026, 12, 5, 12, tzinfo=UTC)
    # First tick only starts the schedule.
    assert await backup.backup_tick(db, first) is None
    assert await backup.backup_tick(db, first + timedelta(hours=1)) is None
    # The next backup hour, server local time.
    local = (first + timedelta(days=1)).astimezone().replace(hour=hour, minute=5)
    job = await backup.backup_tick(db, local.astimezone(UTC))
    assert job is not None and job.type == "backup"
    # Not twice in one night, and never while one is unfinished.
    assert await backup.backup_tick(db, local.astimezone(UTC) + timedelta(minutes=30)) is None
    assert await backup.backup_tick(db, local.astimezone(UTC) + timedelta(days=1)) is None
    await settings_service.set_value(db, "backup.enabled", False)
    await db.commit()
    await db.execute(delete(Job))
    assert await backup.backup_tick(db, local.astimezone(UTC) + timedelta(days=2)) is None


async def test_status_settings_and_backup_now(
    authed: AsyncClient, folder: Path, db: AsyncSession
) -> None:
    anon = AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]
    assert (await anon.get("/api/backups")).status_code == 401
    assert (await anon.post("/api/backups")).status_code == 401
    assert (await anon.put("/api/backups/settings", json={})).status_code == 401

    (folder / "krill-20261204-030000.dump").write_bytes(b"x" * 10)
    (folder / "other.txt").write_bytes(b"x")
    s = (await authed.get("/api/backups")).json()
    assert s["settings"] == {"enabled": True, "hour": 3, "retention_days": 14}
    assert s["folder_ok"] is True and s["last_job"] is None and s["next_run"]
    assert [(f["name"], f["kind"], f["size"]) for f in s["files"]] == [
        ("krill-20261204-030000.dump", "database", 10)
    ]

    bad = await authed.put(
        "/api/backups/settings", json={"enabled": True, "hour": 24, "retention_days": 7}
    )
    assert bad.status_code == 422
    ok = await authed.put(
        "/api/backups/settings", json={"enabled": False, "hour": 2, "retention_days": 7}
    )
    assert ok.status_code == 200
    s = (await authed.get("/api/backups")).json()
    assert s["settings"] == {"enabled": False, "hour": 2, "retention_days": 7}
    assert s["next_run"] is None

    job = await authed.post("/api/backups")
    assert job.status_code == 202 and job.json()["type"] == "backup"
    assert (await authed.post("/api/backups")).status_code == 409
    s = (await authed.get("/api/backups")).json()
    assert s["last_job"]["id"] == job.json()["id"]
    assert await db.scalar(select(func.count()).select_from(Job)) == 1


def test_migrate_backs_up_first(folder: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []

    def dump(folder: Path, label: str = "", **kw: object) -> Path:
        calls.append(label)
        return fake_dump(folder, label)

    monkeypatch.setattr(backup, "dump_database", dump)
    cfg = alembic_config()
    # Up to date: nothing to back up.
    assert cli.migrate(cfg) == 0 and calls == []
    command.downgrade(cfg, "-1")
    try:
        assert cli.migrate(cfg) == 0
        assert len(calls) == 1 and calls[0].startswith("pre-migration-")
        assert list(folder.glob("krill-*-pre-migration-*.dump"))
        # A failed backup stops the migration.
        command.downgrade(cfg, "-1")

        def broken(*_: object, **__: object) -> Path:
            raise backup.BackupError("disk full")

        monkeypatch.setattr(backup, "dump_database", broken)
        assert cli.migrate(cfg) == 1
        head = ScriptDirectory.from_config(cfg).get_current_head()
        assert asyncio.run(cli._db_state(TEST_DATABASE_URL))[0] not in (None, head)
        assert cli.migrate(cfg, make_backup=False) == 0
    finally:
        command.upgrade(cfg, "head")


def test_restore_refuses_while_krill_is_connected(folder: Path) -> None:
    (folder / "krill-20261204-030000.dump").write_bytes(b"x")
    assert cli.restore("missing.dump", yes=True, database_url=TEST_DATABASE_URL) == 1

    async def hold() -> int:
        conn = await asyncpg.connect(TEST_DATABASE_URL.replace("+asyncpg", ""))
        try:
            return await asyncio.to_thread(
                cli.restore, "krill-20261204-030000.dump", yes=True, database_url=TEST_DATABASE_URL
            )
        finally:
            await conn.close()

    assert asyncio.run(hold()) == 1
    assert [b.path.name for b in backup.list_backups(folder)] == ["krill-20261204-030000.dump"]


@pytest.mark.skipif(not _pg_tools(), reason="needs pg_dump, pg_restore and psql 17 on PATH")
async def test_dump_and_restore_round_trip(
    db: AsyncSession, folder: Path, scanned: dict[str, Track]
) -> None:
    """A real backup restored into a second database holds the same library."""
    tracks = await db.scalar(select(func.count()).select_from(Track))
    dump = await asyncio.to_thread(backup.dump_database, folder, database_url=TEST_DATABASE_URL)
    target = TEST_DATABASE_URL.rsplit("/", 1)[0] + "/krill_test_restore"
    await asyncio.to_thread(backup.restore_database, dump, database_url=target)
    conn = await asyncpg.connect(target.replace("+asyncpg", ""))
    try:
        assert await conn.fetchval("SELECT count(*) FROM tracks") == tracks
        assert await conn.fetchval("SELECT count(*) FROM users") == 0
        assert await conn.fetchval("SELECT version_num FROM alembic_version")
    finally:
        await conn.close()
    # Restoring again replaces it (drop and create), and the CLI keeps a pre-restore copy.
    assert (await asyncio.to_thread(cli.restore, dump.name, yes=True, database_url=target)) == 0
    assert list(folder.glob("krill-*-pre-restore.dump"))


def test_pg_env_keeps_the_password_off_the_command_line() -> None:
    env = backup.pg_env("postgresql+asyncpg://u:p%40ss@db:5433/krill")
    assert (env["PGHOST"], env["PGPORT"], env["PGUSER"], env["PGPASSWORD"], env["PGDATABASE"]) == (
        "db",
        "5433",
        "u",
        "p@ss",
        "krill",
    )
    assert env.get("PATH") == os.environ.get("PATH")
