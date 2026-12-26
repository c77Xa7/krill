# Krill

Self-hosted music library manager and player. See `PROJECT.md` for the specification and `CLAUDE.md` for development rules.

## Quick start

**Windows:** install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it once, then
double-click **Setup Krill.cmd**. It asks for your music and backup folders, writes `.env`, starts Krill, shows
the setup code and opens the browser. Run it again to update; it keeps your settings.

**Anywhere else:**

```sh
cp .env.example .env   # then set APP_SECRET_KEY and POSTGRES_PASSWORD
docker compose up -d
```

Open http://localhost:4747 and create the owner account. It asks for a setup code:
`docker compose exec api krill setup-code` shows it.
HTTPS (for example Tailscale Serve in front of port 4747) is the recommended way to reach Krill.

## Documentation

- [Install on Windows Server](docs/install.md): Docker Desktop, `.env`, Tailscale HTTPS, first run,
  MusicBee import, the apps, upgrades, troubleshooting, Hyper-V VM fallback
- [Backups and restore](docs/backups.md)
- [Windows app](docs/windows.md) and [Linux app](docs/linux.md). The Android app is separate and will be on Google Play; its code is not here
- [Subsonic apps](docs/subsonic.md), [Transcoding](docs/transcoding.md)
- [Releasing](docs/releasing.md), [Changelog](CHANGELOG.md), [Performance](docs/perf.md)

## Licence

Copyright (C) 2026 c77Xa7. Krill's server, web app and desktop apps (Windows and Linux) are free software under the
[GNU Affero General Public License, version 3](LICENSE). If you give out a changed version, or run one that other
people use, you must offer them its source code. The Android app is not covered: it is separate and closed.
