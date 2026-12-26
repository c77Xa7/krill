"""Scheduled rescans and the optional file watcher (T1.6). Both only queue scan jobs.

The watcher is off by default. Change events do not cross SMB shares or WSL2 drive mounts
reliably, so edits made on the Windows side are often missed; the scheduled scan is the
dependable path and the watcher only makes changes appear sooner.
"""

import asyncio
import contextlib
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

import watchfiles
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.library import folders
from app.library.jobs import request_scan
from app.library.models import LibraryRoot
from app.models import Job

log = logging.getLogger("krill.schedule")

_LOCK = 0x6B6C_7363  # advisory lock id: one scheduler decision at a time across workers


async def scheduler_tick(db: AsyncSession, now: datetime | None = None) -> Job | None:
    """Queue an incremental scan if the interval has passed. Returns the job it queued."""
    now = now or datetime.now(UTC)
    interval = int(await settings_service.get(db, "library.scan_interval_minutes") or 0)
    if interval <= 0:
        return None
    last = await settings_service.get(db, "library.last_scheduled_scan")
    if last and now - datetime.fromisoformat(last) < timedelta(minutes=interval):
        return None
    if not (await db.execute(select(func.pg_try_advisory_xact_lock(_LOCK)))).scalar_one():
        return None
    if (await db.execute(select(LibraryRoot.id).limit(1))).first() is None:
        return None
    job = await request_scan(db, trigger="schedule")
    await settings_service.set_value(db, "library.last_scheduled_scan", now.isoformat())
    await db.commit()
    return job


async def _watch_config(db: AsyncSession) -> tuple[list[Path], set[str]]:
    if not await settings_service.get(db, "library.watcher_enabled"):
        return [], set()
    exts = {e.lower() for e in await settings_service.get(db, "library.audio_extensions")}
    paths = []
    for rel in (await db.execute(select(LibraryRoot.rel_path))).scalars():
        try:
            p = folders.resolve_inside(folders.music_root(), rel)
        except folders.UnsafePath:
            continue
        if p.is_dir():
            paths.append(p)
    return sorted(paths), exts


async def watcher_loop(
    stop: asyncio.Event, *, recheck_ms: int = 30_000, debounce_ms: int = 5_000
) -> None:
    """Watch the roots while the watcher setting is on; queue a scan after changes settle."""
    sm = get_sessionmaker()
    while not stop.is_set():
        async with sm() as db:
            paths, exts = await _watch_config(db)
        if not paths:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), recheck_ms / 1000)
            continue

        def wanted(_: watchfiles.Change, path: str, exts: set[str] = exts) -> bool:
            name = Path(path).name
            return not name.startswith(".") and (
                "." not in name or name.rsplit(".", 1)[-1].lower() in exts
            )  # no dot: probably a folder (renamed or moved albums)

        log.info("watching %d library roots", len(paths))
        async for changes in watchfiles.awatch(
            *paths,
            watch_filter=wanted,
            debounce=debounce_ms,
            stop_event=stop,
            rust_timeout=recheck_ms,
            yield_on_timeout=True,
        ):
            async with sm() as db:
                if changes:
                    await request_scan(db, trigger="watcher")
                    await db.commit()
                    log.info("watcher queued a scan after %d changes", len(changes))
                if await _watch_config(db) != (paths, exts):
                    break  # roots or settings changed: start again with the new set
