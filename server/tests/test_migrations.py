import asyncio

from alembic import command
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import create_async_engine

from tests.conftest import TEST_DATABASE_URL, alembic_config


async def _tables() -> set[str]:
    eng = create_async_engine(TEST_DATABASE_URL)
    async with eng.connect() as conn:
        names = await conn.run_sync(lambda c: set(inspect(c).get_table_names()))
    await eng.dispose()
    return names


def test_migrations_downgrade_and_upgrade_cleanly() -> None:
    cfg = alembic_config()
    command.downgrade(cfg, "base")
    assert not {"users", "settings", "jobs", "auth_tokens"} & asyncio.run(_tables())
    command.upgrade(cfg, "head")
    assert {"users", "settings", "jobs", "auth_tokens", "tracks", "albums"} <= asyncio.run(
        _tables()
    )
