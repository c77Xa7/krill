import logging
import time
from collections.abc import AsyncIterator
from functools import lru_cache
from typing import Any

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings

log = logging.getLogger("krill.db")


def log_slow_queries(engine: AsyncEngine, threshold_ms: int) -> None:
    """Log statements slower than the threshold (T13.4). Only the SQL text is logged, never
    its parameters, which may hold secrets or personal data."""
    if threshold_ms <= 0:
        return

    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def _start(conn: Any, *_: Any) -> None:
        conn.info["krill_query_start"] = time.perf_counter()

    @event.listens_for(engine.sync_engine, "after_cursor_execute")
    def _end(conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        ms = (time.perf_counter() - conn.info.pop("krill_query_start", time.perf_counter())) * 1000
        if ms >= threshold_ms:
            log.warning("slow query", extra={"ms": round(ms), "statement": statement[:2000]})


@lru_cache
def get_engine() -> AsyncEngine:
    engine = create_async_engine(get_settings().database_url, pool_pre_ping=True)
    log_slow_queries(engine, get_settings().slow_query_ms)
    return engine


@lru_cache
def get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(get_engine(), expire_on_commit=False)


async def get_session() -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as session:
        yield session
