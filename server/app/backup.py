"""Database backups (T13.1, PROJECT.md 4.3).

A nightly `backup` job writes a `pg_dump` (custom format) and a gzipped JSON Lines export of
the change log into the backup folder, a Windows folder bind-mounted at `/backups`, so normal
Windows backups include them. Old files are removed after the retention period, but the newest
database dump is always kept. `krill migrate` dumps the database before every migration, and
`krill restore` brings a dump back (docs/backups.md).

Only files named like Krill's own backups are listed or removed; clients never name a file.
"""

import asyncio
import gzip
import json
import logging
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library.models import ChangeSet, TagChange, Track
from app.library.schemas import JobOut
from app.models import Job

log = logging.getLogger("krill.backup")

JOB = "backup"
_LOCK = 0x6B6C_6263  # advisory lock id: one nightly-backup decision at a time across workers
# (klang- before the app was renamed, decision 198)
# krill-20261205-030000.dump, krill-20261205-030000-pre-migration-6e641f40d89a.dump,
# krill-20261205-030000-changelog.jsonl.gz
_NAME = re.compile(r"^(?:krill|klang)-(\d{8}-\d{6})(-[a-z0-9-]+)?\.(dump|jsonl\.gz)$")


class BackupError(Exception):
    """pg_dump or pg_restore failed, or the backup folder is unusable."""


def backup_dir() -> Path:
    return get_settings().backup_dir


def stamp(now: datetime | None = None) -> str:
    return (now or datetime.now(UTC)).strftime("%Y%m%d-%H%M%S")


def pg_env(database_url: str) -> dict[str, str]:
    """libpq environment for the database. The password goes in the environment, never on the
    command line where `ps` would show it."""
    u = make_url(database_url)
    return {
        **os.environ,
        "PGHOST": u.host or "localhost",
        "PGPORT": str(u.port or 5432),
        "PGUSER": u.username or "",
        "PGPASSWORD": u.password or "",
        "PGDATABASE": u.database or "",
    }


def _run(args: list[str], env: dict[str, str]) -> None:
    exe = shutil.which(args[0])
    if exe is None:
        raise BackupError(f"{args[0]} is not installed")
    r = subprocess.run([exe, *args[1:]], env=env, capture_output=True, text=True, check=False)  # noqa: S603
    if r.returncode != 0:
        lines = (r.stderr or r.stdout).strip().splitlines()
        raise BackupError(f"{args[0]} failed: {lines[-1] if lines else r.returncode}")


def dump_database(
    folder: Path, label: str = "", *, at: str | None = None, database_url: str | None = None
) -> Path:
    """Write `krill-<stamp>[-label].dump` into `folder` and return it. The dump is written under
    a temporary name and renamed when pg_dump succeeds, so a half-written file never looks
    like a backup."""
    if not folder.is_dir():
        raise BackupError(f"The backup folder {folder} does not exist. Set BACKUP_PATH in .env.")
    name = f"krill-{at or stamp()}{'-' + label if label else ''}.dump"
    partial = folder / f".{name}.partial"
    try:
        _run(
            ["pg_dump", "--format=custom", "--no-owner", f"--file={partial}"],
            pg_env(database_url or get_settings().database_url),
        )
        dest = folder / name
        partial.replace(dest)
    finally:
        partial.unlink(missing_ok=True)
    return dest


def restore_database(dump: Path, *, database_url: str | None = None) -> None:
    """Replace the database with `dump`: drop it, create it empty, pg_restore into it. The
    caller makes sure nothing else is connected and that a copy of the current data exists."""
    env = pg_env(database_url or get_settings().database_url)
    name = env["PGDATABASE"]
    admin = {**env, "PGDATABASE": "postgres"}
    quoted = '"' + name.replace('"', '""') + '"'
    _run(["psql", "-v", "ON_ERROR_STOP=1", "-c", f"DROP DATABASE IF EXISTS {quoted}"], admin)
    _run(["psql", "-v", "ON_ERROR_STOP=1", "-c", f"CREATE DATABASE {quoted}"], admin)
    _run(["pg_restore", "--no-owner", "--exit-on-error", f"--dbname={name}", str(dump)], env)


async def export_changelog(db: AsyncSession, folder: Path, at: str) -> Path:
    """Every logged tag and personal-metadata change as one JSON object per line, gzipped,
    readable without Postgres. Embedded art bytes are left out."""
    name = f"krill-{at}-changelog.jsonl.gz"
    partial = folder / f".{name}.partial"
    rows = await db.stream(
        select(ChangeSet, TagChange.field, TagChange.old_value, TagChange.new_value, Track)
        .join(TagChange, TagChange.change_set_id == ChangeSet.id, isouter=True)
        .join(Track, Track.id == ChangeSet.track_id)
        .order_by(ChangeSet.id, TagChange.id)
        .execution_options(yield_per=1000)
    )
    try:
        with gzip.open(partial, "wt", encoding="utf-8") as f:
            async for cs, field, old, new, track in rows:
                line = {
                    "change_set": cs.id,
                    "time": cs.created_at.isoformat(),
                    "source": cs.source,
                    "user_id": cs.user_id,
                    "job_id": cs.job_id,
                    "undone_by": cs.undone_by_id,
                    "track_id": track.id,
                    "root_id": track.library_root_id,
                    "path": track.relative_path,
                    "field": field,
                    "old": old,
                    "new": new,
                }
                f.write(json.dumps(line, ensure_ascii=False) + "\n")
        dest = folder / name
        partial.replace(dest)
    finally:
        partial.unlink(missing_ok=True)
    return dest


@dataclass(frozen=True)
class BackupFile:
    path: Path
    created: datetime
    kind: Literal["database", "changelog"]


def list_backups(folder: Path) -> list[BackupFile]:
    """Krill's own backup files in `folder`, newest first. Anything else there is ignored."""
    if not folder.is_dir():
        return []
    found = []
    for f in folder.iterdir():
        m = _NAME.match(f.name)
        if m and f.is_file():
            created = datetime.strptime(m.group(1), "%Y%m%d-%H%M%S").replace(tzinfo=UTC)
            found.append(
                BackupFile(f, created, "database" if m.group(3) == "dump" else "changelog")
            )
    return sorted(found, key=lambda b: (b.created, b.path.name), reverse=True)


def prune(folder: Path, retention_days: int, now: datetime | None = None) -> list[str]:
    """Remove backups older than the retention period, never the newest database dump."""
    cutoff = (now or datetime.now(UTC)) - timedelta(days=retention_days)
    files = list_backups(folder)
    newest_dump = next((b for b in files if b.kind == "database"), None)
    removed = []
    for b in files:
        if b.created < cutoff and b is not newest_dump:
            b.path.unlink(missing_ok=True)
            removed.append(b.path.name)
    return removed


async def backup_job(ctx: JobContext) -> dict[str, Any]:
    folder = backup_dir()
    at = stamp()
    try:
        dump = await asyncio.to_thread(dump_database, folder, at=at)
    except BackupError as e:
        raise JobFailed(str(e)) from None
    async with get_sessionmaker()() as db:
        changelog = await export_changelog(db, folder, at)
        retention = int(await settings_service.get(db, "backup.retention_days"))
    removed = prune(folder, retention)
    files = [dump, changelog]
    log.info("backup done", extra={"files": [f.name for f in files], "removed": removed})
    return {
        "files": [f.name for f in files],
        "bytes": sum(f.stat().st_size for f in files),
        "removed": removed,
    }


async def _unfinished(db: AsyncSession) -> Job | None:
    return await db.scalar(
        select(Job).where(Job.type == JOB, Job.status.in_(("queued", "running"))).limit(1)
    )


def _due(now: datetime, hour: int) -> datetime:
    """The most recent scheduled time at or before `now`, in the server's local time (TZ)."""
    local = now.astimezone()
    due = local.replace(hour=hour, minute=0, second=0, microsecond=0)
    return due if due <= local else due - timedelta(days=1)


async def backup_tick(db: AsyncSession, now: datetime | None = None) -> Job | None:
    """Queue the nightly backup once the backup hour has passed. On the first tick the schedule
    starts from now, so a new install does not back up the moment it starts."""
    now = now or datetime.now(UTC)
    if not await settings_service.get(db, "backup.enabled"):
        return None
    if not (await db.execute(select(func.pg_try_advisory_xact_lock(_LOCK)))).scalar_one():
        return None
    last = await settings_service.get(db, "backup.last_scheduled")
    if last is None:
        await settings_service.set_value(db, "backup.last_scheduled", now.isoformat())
        await db.commit()
        return None
    due = _due(now, int(await settings_service.get(db, "backup.hour")))
    if datetime.fromisoformat(last) >= due or await _unfinished(db) is not None:
        await db.commit()
        return None
    job = await queue.enqueue(db, JOB, max_attempts=2)
    await settings_service.set_value(db, "backup.last_scheduled", now.isoformat())
    await db.commit()
    return job


# --- API: status and settings (Settings → Backups) -----------------------------------------

router = APIRouter(prefix="/api/backups", tags=["backups"])


class BackupSettings(BaseModel):
    enabled: bool
    # Hour of the nightly backup, server local time (TZ in .env).
    hour: Annotated[int, Field(ge=0, le=23)]
    retention_days: Annotated[int, Field(ge=1, le=3650)]


class BackupFileOut(BaseModel):
    name: str
    kind: Literal["database", "changelog"]
    size: int
    created_at: datetime


class BackupStatus(BaseModel):
    settings: BackupSettings
    # False when nothing is mounted at the backup folder: backups would fail.
    folder_ok: bool
    free_bytes: int | None
    next_run: datetime | None
    last_job: JobOut | None
    files: list[BackupFileOut]


async def _settings(db: AsyncSession) -> BackupSettings:
    return BackupSettings(
        enabled=await settings_service.get(db, "backup.enabled"),
        hour=await settings_service.get(db, "backup.hour"),
        retention_days=await settings_service.get(db, "backup.retention_days"),
    )


@router.get("")
async def get_backup_status(_: CurrentAuth, db: DbSession) -> BackupStatus:
    s = await _settings(db)
    folder = backup_dir()
    last = await db.scalar(select(Job).where(Job.type == JOB).order_by(Job.id.desc()).limit(1))
    files = list_backups(folder)
    next_run = None
    if s.enabled:
        next_run = _due(datetime.now(UTC), s.hour) + timedelta(days=1)
    return BackupStatus(
        settings=s,
        folder_ok=folder.is_dir(),
        free_bytes=shutil.disk_usage(folder).free if folder.is_dir() else None,
        next_run=next_run,
        last_job=JobOut.model_validate(last, from_attributes=True) if last else None,
        files=[
            BackupFileOut(
                name=b.path.name, kind=b.kind, size=b.path.stat().st_size, created_at=b.created
            )
            for b in files[:50]
        ],
    )


@router.put("/settings")
async def put_backup_settings(
    body: BackupSettings, _: CurrentAuth, db: DbSession
) -> BackupSettings:
    for key, value in body.model_dump().items():
        await settings_service.set_value(db, f"backup.{key}", value)
    await db.commit()
    return body


@router.post("", status_code=status.HTTP_202_ACCEPTED)
async def start_backup(auth: CurrentAuth, db: DbSession) -> JobOut:
    """Back up now. One backup at a time."""
    if await _unfinished(db) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "A backup is already running")
    job = await queue.enqueue(db, JOB, user_id=auth[0].id, max_attempts=1, priority=5)
    await db.commit()
    await db.refresh(job)
    return JobOut.model_validate(job, from_attributes=True)
