# Performance notes

## M1 scan (T1.11), 2026-12-04

**Library:** 10,000 generated files (`scripts/make_scale_library.py`): 500 artists,
1,000 albums, MP3/M4A/Ogg Vorbis/Opus clips of about 3 seconds, 366 MB in total.

**Machine:** Intel Core i5-11400 (6 cores), Windows Server 2022, files on the local SSD (C:),
Postgres 17 in Docker (dev Compose DB). Scanner run in-process from source
(`scripts/bench_scan.py`), not through the worker container.

| Run | Time | Tag reads | Files/s |
|---|---:|---:|---:|
| Full scan (empty index) | 34.4 s | 10,000 | 291 |
| Incremental, nothing changed | 0.2 s | 0 | 50,986 |
| Incremental, 100 files touched | 0.5 s | 100 | 21,783 |
| Full rescan (all files re-read) | 23.5 s | 10,000 | 426 |
| Audio hash job (all tracks, 2 at a time; separate run) | 148.4 s | 0 | 67 |

An incremental rescan of 10,000 unchanged files only lists folders and compares size and
modified time: no tag is read. That is what the 15-minute scheduled scan does.

### Caveats for the real deployment
- These are best-case numbers. In production the files sit on NTFS and reach the Linux
  containers through SMB or a WSL2 drive mount, where every `stat` and file read is a
  network or 9P round trip. Expect the full scan and especially the hash job to be several
  times slower, and HDDs to be slower again. The owner checkpoint records real figures.
- The audio hash reads every byte of every file, so its time grows with library size in
  bytes, not track count. It runs as a low-priority background job after scans and only for
  new or changed files.
- Real albums are larger files than these 3-second clips; tag reading cost is dominated by
  opening the file and parsing the tag block, so full-scan time per file should stay similar
  while hashing time grows with file size.

### Reproduce
```
uv run --project server python scripts/make_test_library.py --out ./test-library
uv run --project server python scripts/make_scale_library.py --source ./test-library --out ./scale-library --count 10000
uv run --project server python scripts/bench_scan.py --library ./scale-library --hash
```
The bench script uses its own `krill_bench` database on the dev Postgres and wipes it on
every run.

## M3 track queries (T3.4), 2026-12-05

**Dataset:** 100,000 synthetic track rows (database only, no files) from
`scripts/bench_query.py`: 5,000 artists, 8,333 albums, 8 genres, a `mood` tag on every
track and ratings for a fifth of them. Same machine and Postgres as above.

Each query fetches a 100-row page through `app/library/query.py`, the code behind
`POST /api/tracks/query`. Medians of 7 runs; "next page" uses the keyset cursor.

| Query | First page (median) | Next page (median) | Matches |
|---|---:|---:|---:|
| Default sort (artist, album, disc, track) | 6 ms | 5 ms | 100,000 |
| Sort by title | 7 ms | 4 ms | 100,000 |
| Sort by year desc, then title | 11 ms | 10 ms | 100,000 |
| Recently added | 5 ms | 4 ms | 100,000 |
| Search 'artist 42' | 19 ms | 19 ms | 3,931 |
| Title contains 'abc' | 10 ms | 9 ms | 739 |
| Genre = Jazz, year 1990-1999 | 22 ms | 21 ms | 1,922 |
| Tag mood = calm | 7 ms | 6 ms | 25,000 |
| Rating >= 80 (personal) | 8 ms | 7 ms | 5,455 |
| Lossless, sorted by bitrate desc | 47 ms | 49 ms | 25,000 |

All well under the 300 ms target. What keeps them fast:
- Expression indexes that match the sort keys exactly (`lower(coalesce(artist, ''))`, ...,
  then `id`), so a one-direction sort is an index scan plus a row comparison for the cursor.
- `pg_trgm` GIN indexes on title, artist, album and album artist for "contains".
- The `search` tsvector GIN index for prefix search.
- Sorts on columns without a matching index (bitrate, mixed directions) fall back to a
  top-N sort, still under 50 ms at this size.

Postgres must have statistics (`ANALYZE`, which autovacuum runs after a scan); without
them the planner ignored the sort indexes and the first page took 150 to 200 ms.

### Reproduce
```
uv run --project server python scripts/bench_query.py
```

## M13 re-run (T13.4), 2026-12-05

Same machine, generated libraries and scripts as above, on the M13 code.

### Scan, 10,000 files (in-process, local SSD)

| Run | Time | Tag reads | Files/s |
|---|---:|---:|---:|
| Full scan (empty index) | 31.7 s | 10,000 | 315 |
| Incremental, nothing changed | 0.2 s | 0 | 48,928 |
| Incremental, 100 files touched | 0.6 s | 100 | 16,690 |
| Full rescan (all files re-read) | 31.3 s | 10,000 | 319 |
| Audio hash job (all tracks, separate run) | 169.9 s | 0 | 59 |

The first run of the M13 re-run took 83.0 s for the full scan: album grouping issued one
`UPDATE` per track, and SQLAlchemy checked each one against every object in the session.
Grouping now sets `album_id` on the loaded tracks and flushes them as one batch, which brought
the full scan back to the M1 figure. The incremental rescan still reads no tags (T1.11).

### Track queries, 100,000 rows (`scripts/bench_query.py`)

| Query | First page (median) | Next page (median) | Matches |
|---|---:|---:|---:|
| Default sort (artist, album, disc, track) | 6 ms | 4 ms | 100,000 |
| Sort by title | 5 ms | 4 ms | 100,000 |
| Sort by year desc, then title | 11 ms | 10 ms | 100,000 |
| Recently added | 5 ms | 4 ms | 100,000 |
| Search 'artist 42' | 21 ms | 20 ms | 3,931 |
| Title contains 'abc' | 18 ms | 20 ms | 739 |
| Genre = Jazz, year 1990-1999 | 22 ms | 21 ms | 1,922 |
| Tag mood = calm | 6 ms | 5 ms | 25,000 |
| Rating >= 80 (personal) | 7 ms | 6 ms | 5,455 |
| Lossless, sorted by bitrate desc | 57 ms | 65 ms | 25,000 |

All under the 300 ms target, and all but the bitrate sort under decision 40's 50 ms.

### The Docker stack: time and memory

The release image (`docker compose`, separate `krill-drill` project), with the 10,000-file
library bind-mounted from the C: drive through Docker Desktop's WSL2 engine, as in production.
Memory from `docker stats` every 2 seconds, from start through the scan and hash job.

| | Time | Peak memory |
|---|---:|---:|
| api (idle after start / peak while serving the scan and UI) | | 106 MiB / 122 MiB |
| worker (scan, then audio hash) | scan 132 s, hash 442 s | 180 MiB |
| db (Postgres 17) | | 139 MiB |

The whole stack stays under 450 MiB, well inside the 2 GB the install guide asks for. Reading
Windows files through the WSL2 mount makes the scan about four times and the hash about 2.6
times slower than in-process on the same disk; later scheduled scans are incremental.

### Slow-query logging

Statements over `SLOW_QUERY_MS` (500 ms) are logged as warnings, with the SQL but never its
parameters, and appear under **Jobs → Errors** with "Include warnings". In the benchmark runs
the only statements logged as slow were the bulk inserts that seed the 100,000 rows; none of
the timed queries or scan statements crossed the threshold.
