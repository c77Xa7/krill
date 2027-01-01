import os
import tempfile

# Tests run against a real Postgres: the dev Compose DB by default (127.0.0.1:5434),
# or whatever TEST_DATABASE_URL points at (CI uses a service container).
TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://krill:krill@localhost:5434/krill_test"
)
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
os.environ.setdefault("APP_SECRET_KEY", "test-secret-key")
# Art cache, transcodes and imports go to a throwaway folder, never /data (CI cannot create it).
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="krill-test-data-"))
os.environ.setdefault("BACKUP_DIR", tempfile.mkdtemp(prefix="krill-test-backups-"))

import asyncio  # noqa: E402
import importlib.util  # noqa: E402
import json  # noqa: E402
import shutil  # noqa: E402
import sys  # noqa: E402
from collections.abc import AsyncIterator  # noqa: E402
from pathlib import Path  # noqa: E402
from types import ModuleType  # noqa: E402
from typing import Any  # noqa: E402

import asyncpg  # noqa: E402
import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from httpx import ASGITransport, AsyncClient  # noqa: E402
from sqlalchemy import select, text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app.auth.service import setup_code  # noqa: E402
from app.db import get_sessionmaker  # noqa: E402
from app.library import folders  # noqa: E402
from app.library.models import LibraryRoot, Track  # noqa: E402
from app.main import create_app  # noqa: E402

SERVER_DIR = Path(__file__).resolve().parent.parent
GENERATOR = SERVER_DIR.parent / "scripts" / "make_test_library.py"


def load_generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("make_test_library", GENERATOR)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses need the module registered
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def test_library(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The generated synthetic library, built once per test session. Treat as read-only."""
    if shutil.which("ffmpeg") is None:
        pytest.skip("ffmpeg not installed")
    out = tmp_path_factory.mktemp("library") / "music"
    assert load_generator().main(["--out", str(out)]) == 0
    return out


@pytest.fixture(scope="session")
def manifest(test_library: Path) -> list[dict[str, Any]]:
    return json.loads((test_library / "manifest.json").read_text(encoding="utf-8"))["tracks"]


def alembic_config() -> Config:
    cfg = Config(str(SERVER_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER_DIR / "migrations"))
    cfg.set_main_option("sqlalchemy.url", TEST_DATABASE_URL)
    cfg.attributes["configure_logger"] = False
    return cfg


async def _ensure_database() -> None:
    url = TEST_DATABASE_URL.replace("postgresql+asyncpg", "postgresql")
    base, name = url.rsplit("/", 1)
    conn = await asyncpg.connect(f"{base}/postgres")
    try:
        if not await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", name):
            await conn.execute(f'CREATE DATABASE "{name}"')
    finally:
        await conn.close()


@pytest.fixture(scope="session", autouse=True)
def migrated_db() -> None:
    asyncio.run(_ensure_database())
    cfg = alembic_config()
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")


@pytest.fixture(autouse=True)
async def clean_tables(migrated_db: None) -> None:
    async with get_sessionmaker()() as s:
        await s.execute(
            text(
                "TRUNCATE users, settings, jobs, auth_tokens, library_roots, artists, albums, "
                "scan_runs, online_lookups RESTART IDENTITY CASCADE"
            )
        )
        await s.commit()


@pytest.fixture
async def db() -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as s:
        yield s


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        c.app = app  # type: ignore[attr-defined]
        yield c


@pytest.fixture
async def authed(client: AsyncClient) -> AsyncClient:
    """The test client, signed in as the owner."""
    owner = {"username": "owner", "password": "correct horse battery", "setup_code": setup_code()}
    r = await client.post("/api/auth/setup", json=owner)
    assert r.status_code == 201, r.text
    client.headers["Authorization"] = f"Bearer {r.json()['token']}"
    return client


@pytest.fixture
def music(test_library: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A private, writable copy of the test library under a fake music mount."""
    mount = tmp_path / "mount"
    lib = mount / "lib"
    shutil.copytree(test_library, lib)
    (lib / "manifest.json").unlink()
    monkeypatch.setattr(folders, "music_root", lambda: mount)
    return lib


@pytest.fixture
async def root(db: AsyncSession, music: Path) -> LibraryRoot:
    r = LibraryRoot(name="Test", rel_path="lib")
    db.add(r)
    await db.commit()
    return r


@pytest.fixture
async def scanned(db: AsyncSession, root: LibraryRoot) -> dict[str, Track]:
    """The test library scanned into the index, with read-only mode off so tags can be written."""
    from app import settings_service
    from app.jobs import queue
    from app.jobs.context import JobContext
    from app.library import jobs as library_jobs

    job = await queue.enqueue(db, "scan", {"root_id": root.id})
    await db.commit()
    await library_jobs.scan(JobContext(job.id, job.payload))
    await settings_service.set_value(db, "library.read_only", False)
    await db.commit()
    db.expire_all()
    return {t.relative_path: t for t in (await db.execute(select(Track))).scalars()}


def pick(scanned: dict[str, Track], fmt: str) -> Track:
    """The first track of a format, by path."""
    return next(t for rel, t in sorted(scanned.items()) if rel.endswith(f".{fmt}"))
