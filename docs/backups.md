# Backups and restore

Krill's own data lives in Postgres: the library index, the change log (every tag change, with
undo), playlists, ratings and play statistics kept in the database, settings, users and device
tokens, Subsonic credentials and the encrypted OpenRouter key. Tags themselves are in the music
files, which your normal backup covers.

## What Krill backs up

Every night (03:00 server time by default, `TZ` in `.env`) the worker writes two files into the
backup folder (`BACKUP_PATH` in `.env`, mounted at `/backups`):

| File | What it is |
|---|---|
| `krill-<date>-<time>.dump` | The whole database (`pg_dump` custom format), for `krill restore`. |
| `krill-<date>-<time>-changelog.jsonl.gz` | The change log as gzipped JSON Lines: one line per changed field with time, source, track path, old and new value. Readable without Postgres (`gzip -dc file \| more`, or 7-Zip). |

Before every database migration (an upgrade), the api also writes
`krill-<time>-pre-migration-<revision>.dump`. If that backup fails, the api does not migrate and
does not start.

**Settings → Backups** shows the last backup (and its error, if it failed), the next one, free
space and the newest files, with **Back up now**, the time of day and how many days to keep
backups (14 by default). Older files are removed after each nightly backup, but the newest
database dump is always kept. Only files named like Krill's backups are ever removed.

Keep the backup folder on another disk and include it in your Windows backup. Also keep a copy of
`.env` (above all `APP_SECRET_KEY`) in your password manager: a restored database is only fully
usable with the same `APP_SECRET_KEY`. Without it, the OpenRouter key and Subsonic app passwords
must be entered or made again; everything else works.

Not in the backup, because Krill rebuilds it: the cover-art and transcode caches. The app
installers in `/data/downloads` are on the GitHub release.

## Restore

The api and worker must be stopped; `krill restore` refuses while anything else is connected to
the database. Before replacing the database it saves the current one as
`krill-<time>-pre-restore.dump`, so a restore can itself be undone.

```powershell
cd D:\Krill
docker compose stop api worker
docker compose run --rm --no-deps api krill restore krill-20261205-030000.dump
docker compose up -d
```

`krill restore` asks you to type `yes` (add `--yes` to skip the question). On start the api
migrates the restored database to the current schema if it came from an older version.

### On a new machine or a fresh install

1. Install Docker and Krill as in docs/install.md, with the **same `APP_SECRET_KEY`** and a
   `BACKUP_PATH` that holds the dump. Do not create an owner account.
2. Start only the database, restore, then start the rest:
   ```powershell
   docker compose up -d db
   docker compose run --rm --no-deps api krill restore krill-20261205-030000.dump --yes
   docker compose up -d
   ```
3. Sign in with your usual account. Run a scan (Settings → Library folders) so Krill checks the
   files against the index; it only re-reads files whose size or date changed.

### From Klang to Krill

The app was called Klang until 2026-12-25 (PROJECT.md decision 198). Its Docker volumes were `klang_pgdata` and
`klang_appdata`; Krill's are new, so the data has to be copied once. The old volumes stay as they were, in case
you want to go back. In the folder with `.env`, still on the old version:

```powershell
docker compose exec api klang backup
docker compose down
```

Get the new version. In `.env`, rename `KLANG_PORT` and `KLANG_VERSION` to `KRILL_PORT` and `KRILL_VERSION`, and
set `POSTGRES_USER` and `POSTGRES_DB` to `krill` if they are there. Keep `APP_SECRET_KEY`. Then, with the name of
the newest dump:

```powershell
docker compose create
docker run --rm -v klang_appdata:/from:ro -v krill_appdata:/to alpine cp -a /from/. /to/
docker compose up -d --wait db
docker compose run --rm --no-deps api krill restore klang-20261225-143543.dump --yes
docker compose up -d
```

Afterwards sign in again, and enter the OpenRouter key, the SoundCloud app and Subsonic app passwords again.

## Restore drill

Do this once after installing and after major upgrades, on a stack that is not your real one, so
you know the backups work. The drill below uses a separate Compose project (`krill-drill`) on its
own port, with its own volumes and the generated test library, so it never touches the real
install or the real music.

```powershell
# In a clone of the repository, with a .env made from .env.example (test values only):
$env:KRILL_PORT = "4790"; $env:MUSIC_PATH = "./test-library"; $env:BACKUP_PATH = "./drill-backups"
$env:KRILL_VERSION = "drill"   # tag the locally built image ghcr.io/c77xa7/krill:drill, not :latest
uv run --project server python scripts/make_test_library.py --out ./test-library
mkdir drill-backups
docker compose -p krill-drill up -d --build
```

1. Open <http://localhost:4790>, create an owner, add the test library and scan it. Rate a few
   tracks and make a playlist.
2. **Settings → Backups → Back up now**; a `.dump` and a `-changelog.jsonl.gz` appear in
   `drill-backups`.
3. Throw the stack away, volumes included: `docker compose -p krill-drill down -v`.
4. Restore into a fresh stack:
   ```powershell
   docker compose -p krill-drill up -d db
   docker compose -p krill-drill run --rm --no-deps api krill restore <the .dump file> --yes
   docker compose -p krill-drill up -d
   ```
5. Sign in with the same password: the tracks, ratings and playlist are back, and **History**
   still lists the changes.
6. Clean up: `docker compose -p krill-drill down -v`.

A restored database also resumes the jobs that were running when the backup was taken. That
always includes the backup job itself, so a new backup appears in the folder shortly after the
restored stack starts; this is expected.

### Drill record

| Date | Version | Data | Result |
|---|---|---|---|
| 2026-12-05 | M13 (0.1.0) | 10,000 generated files (`make_scale_library.py`), 3 ratings, a 5-track playlist | Passed: after `down -v` and a restore into new volumes, sign-in with the same password worked, 10,000 tracks, the three ratings, the playlist and the History entries were back, and the api migrated and started normally. |
