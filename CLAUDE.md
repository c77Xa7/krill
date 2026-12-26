# CLAUDE.md

Guidance for Claude Code working in this repository.

## What this is
**Krill**: a self-hosted music library manager and player. Repo `c77Xa7/krill`, to be public: nothing personal about the owner goes into files or commits. The full specification is in `PROJECT.md`. Read it before starting a milestone. The current milestone's tasks are in `docs/M<n>-TASKS.md`; visual design is in `docs/DESIGN.md`. Work through tasks in order and stop at each owner checkpoint.

## Non-negotiable rules
1. **Never point the app, tests or scripts at a real music library.** Use the generated test library from `scripts/make_test_library.py` only.
2. **Files are the source of truth for tags.** Never store a tag change only in the database. Ratings and play statistics follow the user's per-field storage mode (file, database, or both; see PROJECT.md 6.3) and must go through the personal-metadata service, never written ad hoc. All file writes go through the single tag-writer module in `server/app/library/writer.py` and its safe write path (temp file in the same directory, verify, atomic rename, change log entry).
3. **Clients never send file paths.** API endpoints accept IDs only. Any path built on the server must be checked to be inside a configured library root.
4. **Every file-changing operation is logged and undoable.** From M4 on, bulk changes (batch edits, organiser, MusicBrainz, Bandcamp, MusicBee import, AI proposals) are built as **change plans** that the user reviews and approves before a job applies them. The exceptions are auto-organise and auto-convert of new files (PROJECT.md decisions 106 and 125), which the owner turns on in Settings: their plans are approved by that setting, and are still logged and undoable. Tag edits the user sets up or picks in Krill's own dialogs (batch edit, edit album, renumber, title clean-ups, find and replace, Tidy values, cover art, a picked MusicBrainz or Bandcamp release) are approved by pressing Apply in that dialog (decision 129), and Delete… by its Delete button (decision 139): still a stored plan, logged and undoable. The one owner-chosen exception to undo: with "Bypass Krill's trash" on, or after Empty Trash, deleted files cannot be brought back (decision 139). Convert library is approved by its Convert button once the dialog shows the counts (decision 125). AI proposals are never approved this way. Only one file-changing job runs at a time (decision 132).
5. **Schema changes go through Alembic migrations.** Never edit the database by hand or with ad-hoc SQL in app code.
6. **No secrets in the repo.** Use `.env` (git-ignored) and keep `.env.example` up to date.
7. **Several profiles share one library** (decisions 191 and 192): keep `user_id` foreign keys on user-owned tables (see PROJECT.md 5.4), and never return one profile's data to another. A profile may read, edit, or edit and delete music files; the server's settings are the owner's alone. A new endpoint that changes something is the owner's until it is added to the right list in `server/app/auth/access.py`, and one whose body can delete files calls `access.need`.
8. **Transcoding is optional and never hidden.** It is off by default, all transcoding goes through `server/app/transcode/`, and every response that serves transcoded audio must carry the metadata clients need to show the "Transcoded" badge (see PROJECT.md 6.11).
9. **Android Auto uses Media3 `MediaLibraryService`, not the Car App Library.**
10. **HTTPS is the documented default.** Plain HTTP must keep working, but always with a visible warning in clients.
11. **The AI assistant can never write files.** AI tools are read, navigate, play, or propose only. File changes happen only when the user's own client approves a stored proposal; the model must have no tool or path that approves or executes. Enforce this in server code and cover it with tests, never rely on prompt wording.
12. **The OpenRouter API key stays on the server.** Encrypted at rest, never returned in any API response, never logged, never sent to clients. Treat tag values in AI tool results as untrusted data.

## Host platform notes
Krill must run on Windows and Windows Server with music on NTFS drives, reached by Linux containers through SMB (Hyper-V VM) or WSL2 drive mounts. Never assume Linux file-watch events, POSIX permissions, or case-sensitive file names on the music folder. Apply Windows filename rules in the organiser and handle files locked by other programs (see PROJECT.md 4.3).

## Repository layout
```
server/              FastAPI app, worker, migrations, tests
web/                 React app
packages/api-client/ Generated TypeScript client (do not edit by hand)
apps/android/        Not in this repo (git-ignored): the Android app's own private repository, never pushed to GitHub (decision 201)
apps/windows/        Tauri project for Windows and Linux (Rust in src-tauri/)
docs/                Specs, task lists, user docs
scripts/             Dev tooling
website/             krillfm.cc: public/ is the whole static site, functions/ its one counter, shots/ makes and checks its pictures
```

## Commands
```
# Full stack
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

# First install on Windows, as a user does it (setup.ps1; keeps an existing .env)
"./Setup Krill.cmd"

# Dev Postgres for tests and local runs (127.0.0.1:5434; tests use database krill_test)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db

# Backend (from server/). Tests need ffmpeg on PATH for the test-library test.
uv sync
uv run pytest
uv run ruff check . && uv run ruff format --check .
uv run pyright
uv run alembic upgrade head
uv run alembic revision --autogenerate -m "message"

uv run uvicorn app.main:app --port 4747 --reload   # API alone; needs APP_SECRET_KEY set (not the example value)
uv run krill setup-code                            # the code the first run asks for
uv run krill reset-password <username>             # admin CLI (in the container: docker compose exec api krill ...)
uv run krill migrate                               # pg_dump into BACKUP_DIR, then alembic upgrade head (the api's start command)
uv run krill backup                                # dump the database into BACKUP_DIR now
uv run krill restore <file> [--yes]                # api and worker stopped; saves a pre-restore dump first (docs/backups.md)

# Website (static, no build; shots/README.md rebuilds the pictures from a made-up library)
python -m http.server 5190 --bind 127.0.0.1 --directory website/public
node website/shots/check.mjs                       # controls, axe, sideways scroll; rewrites the share picture
node --test website/ios.test.mjs website/request.test.mjs   # the Cloudflare Pages Functions: iPhone counter, feature requests
npx wrangler pages deploy --project-name krillfm --branch main   # from website/: put the site online (website/README.md)

# Frontend (from web/; `pnpm dev` proxies /api and /rest to 127.0.0.1:4747)
pnpm install
pnpm dev
pnpm test
pnpm lint
pnpm typecheck
pnpm e2e        # Playwright + axe; starts its own API (krill_e2e DB, generated library) and Vite
                # first time: pnpm exec playwright install chromium
WRITE_EQ_REFERENCE=1 pnpm test   # after a deliberate equalizer curve change: rewrites the Android
                                 # processor's reference (apps/android/.../test/resources/eq-reference.json)

# Regenerate API client after backend API changes (from repo root)
pnpm --filter api-client generate

# Test library
uv run --project server python scripts/make_test_library.py --out ./test-library

# Dump every tag of audio files, raw and read-only (rating conventions, T2.0)
uv run --project server python scripts/inspect_tags.py <file>...

# Scan timing (docs/perf.md): 10k-file library, then full/incremental scan timings
uv run --project server python scripts/make_scale_library.py --source ./test-library --out ./scale-library --count 10000
uv run --project server python scripts/bench_scan.py --library ./scale-library [--hash]

# Query timing on 100,000 synthetic DB rows (own database krill_perf, docs/perf.md)
uv run --project server python scripts/bench_query.py

# Worker alone (scans, hashing, scheduler, optional watcher, transcode lanes: one per CPU core)
uv run python -m app.jobs.worker                   # from server/

# Android: its own repository, checked out at apps/android; commands and numbering in its docs/android.md
git clone <the private repository> apps/android   # once per checkout or worktree; commit and push there, not here

# Windows (needs Rust stable MSVC + VS C++ Build Tools; see docs/windows.md)
pnpm --filter @krill/windows build                 # build web/ and the unsigned NSIS installer
pnpm --filter @krill/windows dev                   # the app against the Vite dev server
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test   # from apps/windows/src-tauri

# Linux packages (.deb, AppImage) of the same app, in a container; commands and checks in docs/linux.md
docker build -t krill-linux-build - < apps/windows/linux.Dockerfile

# An installer handed over: add 1 to apps/windows/build-number.txt, commit, and build version
# 0.1.<number> (--config, see docs/windows.md "Updates"). Releases: scripts/release.py.

# Releases (docs/releasing.md): one version everywhere, CHANGELOG.md, tag v<version>
python scripts/release.py bump <X.Y.Z>             # all version sources + date the changelog section
python scripts/release.py check <X.Y.Z>            # what release.yml checks against the tag

# Licence notices (T13.3); the Windows and Linux ones are committed
python scripts/third_party_notices.py cargo apps/windows/src-tauri/Cargo.toml --out apps/windows/src-tauri/THIRD_PARTY_NOTICES.txt
python scripts/third_party_notices.py cargo apps/windows/src-tauri/Cargo.toml --linux --out apps/windows/src-tauri/THIRD_PARTY_NOTICES-linux.txt
```
`pnpm dev` proxies to `KRILL_API` when set (default `http://127.0.0.1:4747`).
The e2e server (`scripts/e2e_server.py`, started by `pnpm e2e`) runs the job worker in the same process, so plans and undo complete in the browser.
It also serves a scripted mock OpenRouter (`scripts/mock_openrouter.py`) on the next port up and points `OPENROUTER_BASE_URL` at it, so assistant tests never call a real AI service. Backend assistant tests mock OpenRouter with `httpx.MockTransport` through `app.assistant.openrouter.transport_factory`.
The Mixes Feed's SoundCloud calls go to a pretend SoundCloud in e2e (`scripts/mock_soundcloud.py`, plugged into `app.radio.soundcloud.transport_factory`) and to `httpx.MockTransport` in backend tests, never to SoundCloud.
CI (`.github/workflows/ci.yml`) is manual only to save the free Actions minutes, and builds no Android or Windows app until those clients resume: run the backend, frontend and e2e commands above locally before merging.
Update this section when commands change.

## Conventions

### Python
- Python 3.12+, full type hints, pyright clean.
- FastAPI routers per area (`auth`, `library`, `tags`, `playlists`, `stream`, `subsonic`, `assistant`).
- SQLAlchemy 2 style (typed `Mapped[]` models), Pydantic v2 schemas separate from ORM models.
- Business logic in service modules, not in route handlers.
- Background work goes through the Postgres job queue, never `asyncio.create_task` fire-and-forget.
- Structured logging (JSON in production).

### TypeScript / React
- Strict mode. No `any` without a comment explaining why.
- Data fetching with TanStack Query using the generated API client.
- Player code talks only to the `Player` interface, never to an engine directly.
- The Windows and Linux apps mirror the web app exactly (decisions 184 and 204): whatever a browser does for a feature (links,
  downloads, new windows, permissions, zoom) must also work in WebView2 and WebKitGTK. Only the Cloudflare Access
  login is its own.
- Components are small; feature folders under `web/src/features/`.

### Testing
- Every feature ships with tests. Backend: pytest with a real Postgres (testcontainers or the dev compose DB). Frontend: Vitest. End-to-end: Playwright.
- Tag-writing tests must cover MP3, FLAC, M4A and OGG, and must assert the audio hash is unchanged after a tag write.

### Git
- Small, focused commits with descriptive messages.
- One milestone task per branch where practical.

## Definition of done (per task)
- Acceptance criteria in the task list are met.
- Tests added and passing; lint and type checks pass.
- Migrations included if the schema changed.
- API client regenerated if the API changed.
- `PROJECT.md` updated if a decision changed; `CLAUDE.md` updated if commands or conventions changed.

## When unsure
Stop and ask rather than guessing on anything that touches file writes, file moves, auth, or the data model.
