"""Time full and incremental scans of a generated library (T1.11). Results go in docs/perf.md.

Uses its own database (krill_bench on the dev Postgres by default), wiped on every run.

    uv run --project server python scripts/bench_scan.py --library ./scale-library
"""

import argparse
import asyncio
import os
import sys
import tempfile
import time
from pathlib import Path

SERVER = Path(__file__).resolve().parent.parent / "server"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--library", type=Path, required=True)
    p.add_argument(
        "--database-url", default="postgresql+asyncpg://krill:krill@localhost:5434/krill_bench"
    )
    p.add_argument("--touch", type=int, default=100, help="files to modify for the third run")
    p.add_argument("--hash", action="store_true", help="also time the audio hash job")
    args = p.parse_args(argv)

    lib = args.library.resolve()
    if not (lib / ".krill-scale-library").exists() and not (lib / "manifest.json").exists():
        print("Only generated libraries can be benchmarked (no generator marker found).")
        return 1
    os.environ.update(
        DATABASE_URL=args.database_url,
        MUSIC_ROOT=str(lib.parent),
        DATA_DIR=tempfile.mkdtemp(prefix="krill-bench-"),
        APP_SECRET_KEY="bench-not-secret",  # noqa: S106  (throwaway bench database)
        LOG_JSON="false",
    )
    return asyncio.run(run(lib, args.database_url, args.touch, args.hash))


def touch_files(lib: Path, count: int) -> list[Path]:
    audio = {".mp3", ".m4a", ".ogg", ".opus", ".flac"}
    files = sorted(f for f in lib.rglob("*") if f.suffix.lower() in audio)[:count]
    for f in files:
        st = f.stat()
        os.utime(f, (st.st_atime, st.st_mtime + 10))
    return files


async def run(lib: Path, url: str, touch: int, do_hash: bool) -> int:
    import asyncpg
    from alembic import command
    from alembic.config import Config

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

    from sqlalchemy import func, select

    from app.db import get_sessionmaker
    from app.jobs import queue
    from app.jobs.context import JobContext
    from app.library import jobs
    from app.library.models import Album, LibraryRoot, ScanRun, Track

    reads = 0
    real_read = jobs.read_file

    def counting_read(path: Path):  # type: ignore[no-untyped-def]
        nonlocal reads
        reads += 1
        return real_read(path)

    jobs.read_file = counting_read  # type: ignore[assignment]

    sm = get_sessionmaker()
    async with sm() as db:
        db.add(LibraryRoot(name="Bench", rel_path=lib.name))
        await db.commit()

    async def timed(label: str, job_type: str, payload: dict) -> tuple[str, float, int]:
        nonlocal reads
        reads = 0
        async with sm() as db:
            job = await queue.enqueue(db, job_type, payload)
            await db.commit()
        handler = jobs.scan if job_type == "scan" else jobs.hash_tracks
        start = time.perf_counter()
        await handler(JobContext(job.id, job.payload))
        return label, time.perf_counter() - start, reads

    results = [await timed("Full scan (empty index)", "scan", {"full": True})]
    results.append(await timed("Incremental, nothing changed", "scan", {}))
    files = await asyncio.to_thread(touch_files, lib, touch)
    results.append(await timed(f"Incremental, {len(files)} files touched", "scan", {}))
    results.append(await timed("Full rescan (all files re-read)", "scan", {"full": True}))
    if do_hash:
        results.append(await timed("Audio hash job (all tracks)", "hash_tracks", {}))

    async with sm() as db:
        tracks = (await db.execute(select(func.count()).select_from(Track))).scalar_one()
        albums = (await db.execute(select(func.count()).select_from(Album))).scalar_one()
        errors = (await db.execute(select(func.sum(ScanRun.error_count)))).scalar_one()

    print(f"\n{tracks} tracks, {albums} albums, {errors or 0} scan errors\n")
    print("| Run | Time | Tag reads | Files/s |")
    print("|---|---:|---:|---:|")
    for label, secs, n in results:
        rate = f"{tracks / secs:,.0f}" if secs else "-"
        print(f"| {label} | {secs:.1f} s | {n:,} | {rate} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
