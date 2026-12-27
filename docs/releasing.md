# Releasing Krill

Krill uses [semantic versioning](https://semver.org/) with **one version** for the server (Docker
image), the web app and the Windows and Linux apps. A tag `v<version>` builds them all and publishes
them as one GitHub Release. The Android app is separate, with its own version (PROJECT.md 201).

| Part | Version comes from | Artefact |
|---|---|---|
| Server and web app | `server/pyproject.toml` (and `server/uv.lock`), `web/package.json` | `ghcr.io/c77xa7/krill:<version>`, `:<major>.<minor>` and `:latest` |
| Windows | `apps/windows/package.json`, `apps/windows/src-tauri/Cargo.toml` (and `Cargo.lock`) | `Krill_<version>_x64-setup.exe` |
| Linux | the same files | `Krill_<version>_amd64.deb`, `Krill_<version>_amd64.AppImage` |

Every finished update is released this way, so the website's download buttons, which open the latest
release, always give the current apps.

Which number to raise:
- **Patch** (0.2.0 → 0.2.1): fixes only.
- **Minor** (0.2.1 → 0.3.0): new features, or a database migration that upgrades in place.
- **Major** (0.3.0 → 1.0.0): anything that needs the owner to do more than pull and restart, for
  example a change to `.env` or `docker-compose.yml` that is not optional, or an app that must
  be reinstalled.

## Cut a release

1. Make sure the checks pass: run CI by hand (Actions > CI > Run workflow); it no longer runs on every push.
2. Under `## [Unreleased]` in `CHANGELOG.md`, list what changed (Added, Changed, Fixed, Security).
3. Set the version everywhere and date the changelog section:
   ```
   python scripts/release.py bump 0.2.0
   python scripts/release.py check 0.2.0
   ```
4. Commit (`release: 0.2.0`), merge to `main`, then tag that commit and push the tag:
   ```
   git tag v0.2.0
   git push origin v0.2.0
   ```
5. The **Release** workflow (`.github/workflows/release.yml`):
   - checks every version source says 0.2.0 and the changelog has a 0.2.0 section;
   - builds and pushes the Docker image to GHCR;
   - builds the Windows installer and the Linux packages;
   - creates the GitHub Release `v0.2.0` with these files and the changelog section, and with
     `Krill-Server.zip` (what a Docker install needs), `Krill-Windows-App.exe`, `Krill-Linux.deb` and
     `Krill-Linux.AppImage` (the apps again): the website links to these four names, so keep them.
6. Upgrade the server (docs/install.md, "Upgrade"), then copy the installer and the Linux packages into the server's
   `downloads` folder so PCs offer the update.

## Dry run

The same workflow runs as a **dry run** on pull requests that change the release process
(`release.yml`, `scripts/release.py`, `CHANGELOG.md`, the `Dockerfile`) and from **Actions →
Release → Run workflow**. It builds everything and keeps the apps
as workflow artifacts, but pushes no image and creates no release. Its version check
only warns.

## Versions in the code

- The server reports its version from the installed package (`/api/health`, `/api/auth/status`).
- Windows and Linux: Tauri reads `apps/windows/package.json`; the update check compares it with the
  installer in the server's `downloads` folder.
