# Krill M13: Hardening — Task List

Goal: make Krill safe to rely on: backups, documentation, security, performance and a release process.

Prerequisites: M12 complete.

## T13.1 Backups
- Nightly `pg_dump` and change log export to a folder on the Windows side; retention setting; status in settings; restore script; documented restore drill.
- Automatic database backup before every migration.

**Acceptance:** Restore drill completed successfully on a fresh stack.

## T13.2 Documentation
- Install on Windows Server with Docker Desktop (including mounting music drives and Docker Desktop starting after reboot), `.env`, Tailscale Serve HTTPS, first run, MusicBee import, Android install and Android Auto unknown sources, Windows app install, upgrades, troubleshooting, Hyper-V VM fallback.

**Acceptance:** Owner can follow the docs to reinstall from scratch.

## T13.3 Security review
- Dependency audit, secret scanning, auth and rate limits, security headers, CORS, path traversal tests, signed URL tests, AI key and approval tests re-run.
- Generate `THIRD_PARTY_NOTICES` for server, web, Android and Windows builds.

**Acceptance:** No high-severity findings open.

## T13.4 Performance
- Re-run scale tests (100,000 database rows; 10,000 real-format files); memory use; slow-query logging.

**Acceptance:** Results recorded in `docs/perf.md` and within targets.

## T13.5 Release process
- Semantic versioning, changelog, tagged releases building the Docker image, APK and Windows installer.

**Acceptance:** A tagged release produces all three artefacts.

## T13.6 Observability
- Structured logs with rotation, admin page for jobs, errors and storage use.

**Acceptance:** Errors from any job are visible in the admin page.

## Owner checkpoint
- Restart the server without touching it and confirm Krill is reachable from the phone over Tailscale, including Android Auto.
