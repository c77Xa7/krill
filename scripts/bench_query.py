"""Time common track queries on a synthetic 100,000-row index (T3.4). Results go in docs/perf.md.

Database rows only: no audio files exist for these tracks. Uses its own database
(krill_perf on the dev Postgres by default), wiped and refilled on every run.

    uv run --project server python scripts/bench_query.py [--rows 100000]
"""

import argparse
import asyncio
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

SERVER = Path(__file__).resolve().parent.parent / "server"

# Rows are built in SQL from generate_series so 100k inserts take seconds.
SEED_SQL = """
INSERT INTO tracks (library_root_id, relative_path, folder, file_size, mtime, format, codec,
    duration, bitrate, sample_rate, bit_depth, title, artist, artists, album, album_artist,
    track_no, disc_no, year, genre, genres, tags, created_at)
SELECT :root, 'perf/' || g || '.flac', 'perf/' || (g / 12), 30000000 + g, 0,
    (ARRAY['flac','mp3','m4a','ogg'])[1 + g % 4], 'codec', 120 + g % 400,
    (ARRAY[128,192,256,320,900])[1 + g % 5], 44100, 16,
    'Song ' || md5(g::text), 'Artist ' || (g % 5000), ARRAY['Artist ' || (g % 5000)],
    'Album ' || (g / 12), 'Artist ' || (g % 5000), 1 + g % 12, 1, 1960 + g % 65,
    (ARRAY['Rock','Pop','Jazz','Electronic','Classical','Hip-Hop','Folk','Metal'])[1 + g % 8],
    ARRAY[(ARRAY['Rock','Pop','Jazz','Electronic','Classical','Hip-Hop','Folk','Metal'])
          [1 + g % 8]],
    jsonb_build_object('mood', jsonb_build_array((ARRAY['calm','happy','dark','warm'])[1 + g % 4])),
    now() - (g || ' minutes')::interval
FROM generate_series(1, :rows) AS g
"""

QUERIES: list[tuple[str, dict[str, Any]]] = [
    ("Default sort (artist, album, disc, track)", {}),
    ("Sort by title", {"sort": [{"field": "title"}]}),
    ("Sort by year desc, then title", {"sort": [{"field": "year", "desc": True},
                                                {"field": "title"}]}),
    ("Recently added", {"sort": [{"field": "added", "desc": True}]}),
    ("Search 'artist 42'", {"q": "artist 42"}),
    ("Title contains 'abc'", {"filter": {"rules": [{"field": "title", "op": "contains",
                                                    "value": "abc"}]}}),
    ("Genre = Jazz, year 1990-1999", {"filter": {"rules": [
        {"field": "genre", "op": "eq", "value": "jazz"},
        {"field": "year", "op": "between", "values": [1990, 1999]}]}}),
    ("Tag mood = calm", {"filter": {"rules": [{"field": "tag:mood", "op": "eq",
                                                "value": "calm"}]}}),
    ("Rating >= 80 (personal)", {"filter": {"rules": [{"field": "rating", "op": "gte",
                                                        "value": 80}]}}),
    ("Lossless, sorted by bitrate desc", {"filter": {"rules": [
        {"field": "format", "op": "in", "values": ["flac"]}]},
        "sort": [{"field": "bitrate", "desc": True}]}),
]  # fmt: skip


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--database-url", default="postgresql+asyncpg://krill:krill@localhost:5434/krill_perf"
    )
    p.add_argument("--rows", type=int, default=100_000)
    p.add_argument("--repeat", type=int, default=7)
    args = p.parse_args(argv)
    os.environ.update(
        DATABASE_URL=args.database_url,
        DATA_DIR=tempfile.mkdtemp(prefix="krill-perf-"),
        APP_SECRET_KEY="bench-not-secret",  # noqa: S106  (throwaway bench database)
        LOG_JSON="false",
    )
    return asyncio.run(run(args.database_url, args.rows, args.repeat))


async def run(url: str, rows: int, repeat: int) -> int:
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

    from sqlalchemy import text

    from app.db import get_sessionmaker
    from app.library import query as engine
    from app.library.models import LibraryRoot
    from app.models import User

    sm = get_sessionmaker()
    start = time.perf_counter()
    async with sm() as db:
        user = User(username="perf", password_hash="x")  # noqa: S106  (cannot sign in)
        root = LibraryRoot(name="Perf", rel_path="perf-synthetic")
        db.add_all([user, root])
        await db.flush()
        await db.execute(text(SEED_SQL), {"root": root.id, "rows": rows})
        # Ratings on a fifth of the tracks.
        await db.execute(
            text(
                "INSERT INTO personal_metadata (user_id, track_id, rating, play_count) "
                "SELECT :u, id, (id % 11) * 10, id % 50 FROM tracks WHERE id % 5 = 0"
            ),
            {"u": user.id},
        )
        await db.commit()
        await db.execute(text("ANALYZE"))
        await db.commit()
        user_id = user.id
    print(f"Seeded {rows:,} tracks in {time.perf_counter() - start:.1f} s\n")

    print("| Query | First page (median) | Next page (median) | Matches |")
    print("|---|---:|---:|---:|")
    for label, body in QUERIES:
        q = engine.TrackQuery.model_validate(body)
        firsts: list[float] = []
        nexts: list[float] = []
        total = 0
        for _ in range(repeat):
            async with sm() as db:
                t0 = time.perf_counter()
                _, cursor, _total = await engine.run(db, user_id, q, cursor=None, limit=100)
                firsts.append(time.perf_counter() - t0)
                if cursor:
                    t0 = time.perf_counter()
                    await engine.run(db, user_id, q, cursor=cursor, limit=100)
                    nexts.append(time.perf_counter() - t0)
        async with sm() as db:
            _, _, counted = await engine.run(db, user_id, q, cursor=None, limit=1, with_total=True)
            total = counted or 0
        ms = lambda xs: f"{statistics.median(xs) * 1000:.0f} ms" if xs else "-"  # noqa: E731
        print(f"| {label} | {ms(firsts)} | {ms(nexts)} | {total:,} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
