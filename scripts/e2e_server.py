"""API server for the Playwright suite (T3.10): fresh database, generated library, one owner.

Never touches a real library: it generates the synthetic test library into a temp folder
and points MUSIC_ROOT there. The database (krill_e2e on the dev Postgres by default) is
dropped and recreated on every start.

    uv run --project server python scripts/e2e_server.py --port 4749
"""

import argparse
import asyncio
import importlib.util
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "server"
# Test-only credentials for a throwaway database; the Playwright suite uses the same values.
USERNAME = "owner"
PASSWORD = os.environ.get("E2E_PASSWORD", "e2e-test-password")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--port", type=int, default=4749)
    p.add_argument(
        "--database-url", default="postgresql+asyncpg://krill:krill@localhost:5434/krill_e2e"
    )
    p.add_argument("--library", type=Path, help="an already generated library to copy instead")
    args = p.parse_args(argv)
    # Only a generated library carries this file: never point the server at real music.
    if args.library and not (args.library / "manifest.json").is_file():
        p.error(f"{args.library} is not a generated library")
    work = Path(tempfile.mkdtemp(prefix="krill-e2e-"))
    os.environ.update(
        DATABASE_URL=args.database_url,
        MUSIC_ROOT=str(work / "mount"),
        DATA_DIR=str(work / "data"),
        # Deliberately missing: a backup fails at once, which the jobs page e2e test relies on.
        BACKUP_DIR=str(work / "backups"),
        APP_SECRET_KEY="e2e-not-secret-key",  # noqa: S106  (throwaway test database)
        LOG_JSON="false",
        # The assistant talks to a scripted mock (scripts/mock_openrouter.py), never OpenRouter.
        OPENROUTER_BASE_URL=f"http://127.0.0.1:{args.port + 1}/api/v1",
    )
    asyncio.run(prepare(args.database_url, work / "mount" / "lib", args.library))

    import uvicorn

    sys.path.insert(0, str(ROOT / "scripts"))
    import mock_openrouter
    import mock_soundcloud

    from app.jobs.worker import main as worker_main
    from app.main import create_app
    from app.radio import soundcloud

    # The Mixes Feed talks to a pretend SoundCloud (scripts/mock_soundcloud.py), never the real one.
    soundcloud.transport_factory = mock_soundcloud.transport

    async def serve() -> None:
        # The job worker runs beside the API so plans, scans and undo complete in the browser.
        config = uvicorn.Config(create_app(), host="127.0.0.1", port=args.port, log_level="warning")
        mock = uvicorn.Config(
            mock_openrouter.app, host="127.0.0.1", port=args.port + 1, log_level="warning"
        )
        worker = asyncio.create_task(worker_main())
        mock_server = asyncio.create_task(uvicorn.Server(mock).serve())
        try:
            await uvicorn.Server(config).serve()
        finally:
            worker.cancel()
            mock_server.cancel()

    asyncio.run(serve())
    return 0


async def prepare(url: str, lib: Path, source: Path | None = None) -> None:
    import asyncpg
    from alembic import command
    from alembic.config import Config

    if source:
        shutil.copytree(source, lib)
    else:
        spec = importlib.util.spec_from_file_location(
            "gen", ROOT / "scripts" / "make_test_library.py"
        )
        assert spec and spec.loader
        gen = importlib.util.module_from_spec(spec)
        sys.modules["gen"] = gen
        spec.loader.exec_module(gen)
        assert gen.main(["--out", str(lib)]) == 0
    (lib / "manifest.json").unlink()

    base, name = url.replace("+asyncpg", "").rsplit("/", 1)
    conn = await asyncpg.connect(f"{base}/postgres")
    await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    await conn.execute(f'CREATE DATABASE "{name}"')
    await conn.close()
    cfg = Config(str(SERVER / "alembic.ini"))
    cfg.set_main_option("script_location", str(SERVER / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)
    cfg.attributes["configure_logger"] = False
    await asyncio.to_thread(command.upgrade, cfg, "head")

    from app.auth.service import create_owner, setup_code
    from app.db import get_sessionmaker
    from app.jobs import queue
    from app.jobs.context import JobContext
    from app.library import jobs
    from app.library.models import LibraryRoot

    async with get_sessionmaker()() as db:
        await create_owner(db, USERNAME, PASSWORD, setup_code())
        root = LibraryRoot(name="Test library", rel_path="lib")
        db.add(root)
        await db.flush()
        job = await queue.enqueue(db, "scan", {"root_id": root.id})
        await db.commit()
    await jobs.scan(JobContext(job.id, job.payload))
    # The server runs on a new event loop: drop connections made on this one.
    from app.db import get_engine

    await get_engine().dispose()


if __name__ == "__main__":
    sys.exit(main())
