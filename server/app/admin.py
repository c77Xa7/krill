"""The admin page's data (T13.6): jobs, recent warnings and errors from the log files, and
storage use. Read-only. Krill has one user in v1 (PROJECT.md 5.4), so any signed-in user is
the admin; add a role check here when there are more."""

import asyncio
import json
import os
import shutil
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import func, select, text

from app.auth.deps import CurrentAuth, DbSession
from app.backup import backup_dir, list_backups
from app.config import get_settings
from app.library.models import Track
from app.library.schemas import JobOut
from app.logging import log_dir
from app.models import Job

router = APIRouter(prefix="/api/admin", tags=["admin"])

JobStatus = Literal["queued", "running", "done", "failed", "cancelled"]
LEVELS = {"WARNING": 30, "ERROR": 40, "CRITICAL": 50}
TAIL_BYTES = 2 * 1024 * 1024  # read at most this much of each log file


class AdminJob(JobOut):
    attempts: int
    max_attempts: int


class AdminJobs(BaseModel):
    counts: dict[str, int]
    jobs: list[AdminJob]


@router.get("/jobs")
async def admin_jobs(
    _: CurrentAuth,
    db: DbSession,
    status: JobStatus | None = None,
    with_error: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> AdminJobs:
    """Newest jobs first. `with_error` keeps jobs that failed or are retrying after an error."""
    counts = dict((await db.execute(select(Job.status, func.count()).group_by(Job.status))).all())
    q = select(Job).order_by(Job.id.desc()).limit(limit)
    if status:
        q = q.where(Job.status == status)
    if with_error:
        q = q.where(Job.error.is_not(None))
    jobs = (await db.execute(q)).scalars()
    return AdminJobs(
        counts={k: int(v) for k, v in counts.items()},
        jobs=[AdminJob.model_validate(j, from_attributes=True) for j in jobs],
    )


class LogEntry(BaseModel):
    time: str
    level: str
    service: str
    logger: str
    message: str
    job_id: int | None = None
    # The traceback or other detail, shortened.
    detail: str | None = None


def _tail(path: Path) -> list[str]:
    with path.open("rb") as f:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        f.seek(max(0, size - TAIL_BYTES))
        data = f.read().decode("utf-8", "replace")
    lines = data.splitlines()
    return lines[1:] if size > TAIL_BYTES else lines  # the first line may be cut


def read_log_entries(folder: Path, min_level: int, limit: int) -> list[LogEntry]:
    entries: list[LogEntry] = []
    files = sorted(folder.glob("*.log")) + sorted(folder.glob("*.log.1")) if folder.is_dir() else []
    for path in files:
        service = path.name.split(".", 1)[0]
        for line in _tail(path):
            try:
                rec: dict[str, Any] = json.loads(line)
            except ValueError:
                continue
            if LEVELS.get(str(rec.get("level")), 0) < min_level:
                continue
            extra = rec.get("exc") or rec.get("statement") or rec.get("reason")
            job_id = rec.get("job_id")
            entries.append(
                LogEntry(
                    time=str(rec.get("time", "")),
                    level=str(rec.get("level")),
                    service=service,
                    logger=str(rec.get("logger", "")),
                    message=str(rec.get("message", ""))[:2000],
                    job_id=job_id if isinstance(job_id, int) else None,
                    detail=str(extra)[-4000:] if extra else None,
                )
            )
    entries.sort(key=lambda e: e.time, reverse=True)
    return entries[:limit]


@router.get("/logs")
async def admin_logs(
    _: CurrentAuth,
    level: Literal["warning", "error"] = "warning",
    limit: Annotated[int, Query(ge=1, le=1000)] = 200,
) -> list[LogEntry]:
    """Recent warnings and errors from the api and worker log files, newest first."""
    return await asyncio.to_thread(read_log_entries, log_dir(), LEVELS[level.upper()], limit)


class FolderUse(BaseModel):
    name: str
    bytes: int
    files: int


class TableUse(BaseModel):
    name: str
    bytes: int


class Storage(BaseModel):
    database_bytes: int
    tables: list[TableUse]
    data: list[FolderUse]
    data_free_bytes: int | None
    backup_bytes: int
    backup_files: int
    backup_free_bytes: int | None
    library_tracks: int
    library_bytes: int
    checked_at: datetime


def _folder_use(root: Path) -> list[FolderUse]:
    """Size of each folder in the app data volume (covers, transcode cache, downloads, logs)."""
    if not root.is_dir():
        return []
    out = []
    for d in sorted(p for p in root.iterdir() if p.is_dir()):
        total = files = 0
        for dirpath, _, names in os.walk(d):
            for n in names:
                try:
                    total += os.stat(os.path.join(dirpath, n)).st_size
                    files += 1
                except OSError:
                    continue  # removed while counting
        out.append(FolderUse(name=d.name, bytes=total, files=files))
    return out


def _free(path: Path) -> int | None:
    return shutil.disk_usage(path).free if path.is_dir() else None


@router.get("/storage")
async def admin_storage(_: CurrentAuth, db: DbSession) -> Storage:
    db_bytes = await db.scalar(text("SELECT pg_database_size(current_database())"))
    tables = await db.execute(
        text(
            "SELECT relname, pg_total_relation_size(relid) FROM pg_catalog.pg_statio_user_tables "
            "ORDER BY 2 DESC LIMIT 10"
        )
    )
    tracks, lib_bytes = (
        await db.execute(select(func.count(), func.coalesce(func.sum(Track.file_size), 0)))
    ).one()
    data_dir = get_settings().data_dir
    data = await asyncio.to_thread(_folder_use, data_dir)
    backups = list_backups(backup_dir())
    return Storage(
        database_bytes=int(db_bytes or 0),
        tables=[TableUse(name=n, bytes=int(b)) for n, b in tables],
        data=data,
        data_free_bytes=_free(data_dir),
        backup_bytes=sum(b.path.stat().st_size for b in backups),
        backup_files=len(backups),
        backup_free_bytes=_free(backup_dir()),
        library_tracks=int(tracks),
        library_bytes=int(lib_bytes),
        checked_at=datetime.now().astimezone(),
    )
