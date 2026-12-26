# Krill M0: Skeleton — Task List

Goal: a running stack with login, a test library, and CI, ready for M1 (scanning).

## T0.1 Repository scaffold
- Create the layout from PROJECT.md section 9.
- Create the private GitHub repo `c77Xa7/krill` and push the scaffold.
- Add `.gitattributes` forcing LF line endings (the host is Windows), `.gitignore`, `.editorconfig`, `README.md` stub, `.env.example`, and the MIT `LICENSE`.
- Default port 4747 in `.env.example` and Compose.
- `.env.example` includes `APP_SECRET_KEY` (used later to encrypt stored secrets such as the OpenRouter key), with instructions to generate a random value.

**Acceptance:** Folders exist; `.env` and `test-library/` are git-ignored.

## T0.2 Backend skeleton
- `server/` managed with uv; FastAPI app factory; settings via Pydantic Settings from environment.
- `GET /api/health` returns status, version, and database connectivity.
- ruff, pyright and pytest configured.

**Acceptance:** `uv run pytest` passes with a health check test; lint and type checks pass.

## T0.3 Database and migrations
- SQLAlchemy 2 async engine and session.
- Alembic configured; first migration creates `users`, `settings`, `jobs`.
- `jobs` table supports claiming with `SELECT ... FOR UPDATE SKIP LOCKED`.

**Acceptance:** `alembic upgrade head` runs on an empty database; migration test passes.

## T0.4 Worker skeleton
- Worker entry point that claims and runs jobs from the `jobs` table.
- One no-op `ping` job type with a test.

**Acceptance:** A queued `ping` job is picked up and marked complete; test covers it.

## T0.5 Docker
- One Dockerfile (multi-stage: build React, then Python runtime with ffmpeg).
- `docker-compose.yml` with `api`, `worker`, `db` (pinned Postgres major version), health checks, named volumes, music bind mount.
- `PUID`/`PGID` support so the app runs as a non-root user matching the host.
- `docker-compose.dev.yml` for hot reload.
- API serves the built React app at `/`.

**Acceptance:** `docker compose up` on a clean machine gives a healthy stack; `/api/health` reports database OK; the React shell loads; files created in the music mount are owned by `PUID:PGID`.

## T0.6 First-run setup and login
- If no user exists, the web app shows a setup screen to create the owner account.
- Password hashed with argon2.
- Login returns a session token; logout invalidates it.
- Device token endpoint (long-lived, revocable) for future Android and Windows apps.
- Login rate limiting.
- CLI command: `reset-password` inside the container.

**Acceptance:** Setup only works once; login, logout and token expiry are tested; rate limit is tested; reset command works.

## T0.7 React shell
- Vite + React + TypeScript strict; TanStack Query; routing.
- Pages: server URL entry (stored locally; prefilled with current origin in the browser), setup, login, empty library page.
- ESLint, Prettier, Vitest configured.

**Acceptance:** A user can enter the server URL, complete setup, log in, and reach the empty library page; Vitest passes.

## T0.8 Generated API client
- `packages/api-client` generated from FastAPI's OpenAPI schema; the web app uses it.

**Acceptance:** One command regenerates the client; the web app compiles against it.

## T0.9 Test library generator
- `scripts/make_test_library.py` uses ffmpeg to generate short clips (sine tones, a few seconds) in MP3, FLAC, M4A and OGG.
- Writes known tags, including Windows-unfriendly titles (characters like `: ? *`, trailing dots) for organiser tests, multi-value artists, compilations, multi-disc albums, embedded cover art, missing tags, and a few deliberate inconsistencies for later health-report tests.
- Deterministic output.

**Acceptance:** Running it twice produces identical tags; at least 30 tracks across all four formats.

## T0.10 CI
- GitHub Actions: backend lint, types, tests; frontend lint, types, tests; Docker image build.
- Build for amd64 only. Publish `ghcr.io/c77xa7/krill` to GHCR on tags.

**Acceptance:** CI passes on the main branch.

## Out of scope for M0
Scanning, tag editing, playback, Subsonic, Android, Windows.
