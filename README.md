<p align="center">
  <a href="https://krillfm.cc"><img src="docs/readme/banner.webp" width="100%" alt="Krill: the music library you run yourself. Under the words, Krill’s album grid in dark mode, full of covers."></a>
</p>

<p align="center">
  <a href="https://github.com/c77Xa7/krill/releases/latest"><img src="https://img.shields.io/github/v/release/c77Xa7/krill?style=for-the-badge&label=release&labelColor=0f0f10&color=c6ff00" alt="Latest release"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/runs%20in-Docker-5b9dff?style=for-the-badge&labelColor=0f0f10" alt="Runs in Docker"></a>
  <a href="#platforms"><img src="https://img.shields.io/badge/apps-Windows%20%C2%B7%20Linux%20%C2%B7%20browser-ff2e88?style=for-the-badge&labelColor=0f0f10" alt="Apps for Windows, Linux and the browser"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-ffe600?style=for-the-badge&labelColor=0f0f10" alt="Licence: AGPL 3.0"></a>
</p>

<p align="center">
  <b><a href="#quick-start">Install</a></b> ·
  <b><a href="#what-it-does">Features</a></b> ·
  <b><a href="#platforms">Platforms</a></b> ·
  <b><a href="#documentation">Docs</a></b> ·
  <b><a href="https://krillfm.cc/demo">Live demo</a></b> ·
  <b><a href="https://krillfm.cc">krillfm.cc</a></b> ·
  <b><a href="https://ko-fi.com/krillfm">Donate</a></b>
</p>

**Krill manages and plays the music files you own, from your own server.** Your music on every device, the way Plex
does it. Your tags, folders and layout under your control, the way MusicBee does it. Krill brings the two together:
one library that you can listen to anywhere, and put right when it's a mess.

- **Your files stay yours.** Tags are written into the files themselves, not locked in a database.
- **Tag edits can be undone.** Krill logs the old and new value of every tag it changes.
- **Nothing is hosted for you.** No Krill account, no subscription, no tracking.

## What it does

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-tags.webp" width="100%" alt="The Edit Album window, with fields for artist, album, label, genre and year.">
      <h3>Fix a messy album in one go</h3>
      Edit one track, an album or a thousand files at once. Krill writes to a copy, checks the audio is untouched, and only then swaps it in.
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-health.webp" width="100%" alt="The Health page, listing mixed years, mixed genres and missing tags, with a Fix all button.">
      <h3>Find what's wrong</h3>
      Health looks for duplicates, missing tracks and tags, mixed years and two spellings of one artist, with fixes beside what it finds.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-playing.webp" width="100%" alt="Now playing: a large cover with synced lyrics and the queue beside it.">
      <h3>Listen properly</h3>
      The original file, gapless, with ReplayGain, a ten-band equalizer, synced lyrics and Chromecast. If anything is transcoded, the player says so.
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-playlist.webp" width="100%" alt="A playlist shown as album covers.">
      <h3>Playlists that suit albums</h3>
      Manual and smart playlists, in folders, shown as covers or tracks. Rank the albums, share them as a chart image. M3U in and out.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-radio.webp" width="100%" alt="The Radio page as a world map, with a dot for each saved station.">
      <h3>Radio and mixes</h3>
      Keep internet stations on a map or in a list. Save DJ mixes with their tracklists, and follow SoundCloud accounts for new ones.
    </td>
    <td width="50%" valign="top">
      <img src="docs/readme/tile-assistant.webp" width="100%" alt="The assistant proposes changing “drum &amp; bass” to “Drum &amp; Bass”, with Review, Approve and Reject buttons.">
      <h3>An assistant that has to ask</h3>
      Say what you want tidied. It writes a proposal, and only you can approve it. Optional, with your own OpenRouter key.
    </td>
  </tr>
</table>

<details>
<summary><b>Everything else it does</b></summary>

<br>

| | |
|---|---|
| **Browse** | By album, artist, label, track or folder. Filter on any tag and keep the filters you use |
| **Organise** | Renames and files your music by a pattern you set |
| **Look up** | Fills in tags from MusicBrainz, and finds missing covers |
| **Tidy** | Finds different spellings of one value. Find and replace, renumber, and remove unwanted tags everywhere |
| **Spectrogram** | Shows whether a FLAC was probably made from an MP3 |
| **Convert** | FLAC to MP3 and more, for one album or everything |
| **Ratings and plays** | Kept in the file, the database or both |
| **MusicBee import** | Brings your ratings, play counts and playlists across |
| **Play history** | Every play, and your top tracks, albums and artists |
| **Scrobble** | To Last.fm and ListenBrainz |
| **Auto-DJ** | Goes on without end with similar tracks, a genre or a decade |
| **Crossfade** | 2 to 12 seconds between tracks, never within an album |
| **Bit-perfect USB** | Android 14 and newer: music goes to a USB DAC unchanged, at its own sample rate |
| **Exclusive output** | Windows app: music goes straight to the sound device (WASAPI), past Windows' mixer, at its own sample rate |
| **Online lyrics and biographies** | Lyrics from LRCLIB, artist pages from Wikipedia and Deezer; off until you turn them on |
| **Virtual tags** | Columns made from other tags, such as "{genre} {decade}s", that sort and filter |
| **Sleep timer** | Pauses after a while, or when the track ends |
| **New releases** | What the artists in your library put out lately |
| **Profiles** | One library for several people, each with their own playlists and permissions |
| **Share links** | Let a friend play one album you may share, until a date you set. Off until you turn it on |
| **Subsonic API** | Use a player you already like |
| **Backups** | Of the database, on a schedule, with a restore command |

</details>

## Make it your colour

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/readme/colours-still.webp">
  <img src="docs/readme/colours.webp" width="100%" alt="Krill’s album grid changing between lime, pink, orange, violet and blue, in dark and light mode.">
</picture>

Dark or light, with any accent you like, in a Classic or a Lively style. Your choice follows you to every device.

## Platforms

<img src="docs/readme/devices.webp" width="100%" alt="Krill on a computer, playing a song with lyrics, and on two phones showing albums and a playlist.">

The server holds your library. Everything else connects to it.

| | Platform | How to get it |
|---|---|---|
| **Server** | Windows 10 and 11, or any 64-bit Intel or AMD computer that runs Docker | [Quick start](#quick-start) |
| **Browser** | Any computer or phone | Nothing to install: open your server's address |
| **Windows app** | Windows 10 and 11, 64-bit | [Download the installer](https://github.com/c77Xa7/krill/releases/latest/download/Krill-Windows-App.exe) |
| **Linux app** | Ubuntu 22.04, Debian 12, Mint 21 and later, 64-bit | [Download the .deb](https://github.com/c77Xa7/krill/releases/latest/download/Krill-Linux.deb) |
| **Linux app** | Other 64-bit Linux | [Download the AppImage](https://github.com/c77Xa7/krill/releases/latest/download/Krill-Linux.AppImage) |
| **Android and Android Auto** | Phones and cars, with offline downloads | Coming to Google Play as a paid app |
| **Subsonic apps** | Symfonium, DSub, Substreamer, Feishin and others | [How to connect one](docs/subsonic.md) |

The Windows installer isn't signed yet, so Windows may say it doesn't know the app: choose **More info**, then
**Run anyway**. No server yet? The Windows and Linux apps also open without one, with radio, mixes and new releases.

## Quick start

You need [Docker](https://www.docker.com/products/docker-desktop/), a folder of music, and about 2 GB of free memory.
The Docker image is for 64-bit Intel and AMD processors.

### Windows, with a setup window

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and start it once.
2. Download [Krill-Server.zip](https://github.com/c77Xa7/krill/releases/latest/download/Krill-Server.zip) and extract it
   to a folder it can stay in.
3. Double-click **Setup Krill**. It asks where your music and backups go, starts Krill, shows your setup code and opens
   the browser.

Never used Docker? The [step-by-step guide](https://krillfm.cc/install) has pictures.

### Anywhere else, with Docker Compose

```sh
mkdir krill && cd krill
curl -fsSLO https://raw.githubusercontent.com/c77Xa7/krill/main/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/c77Xa7/krill/main/.env.example -o .env
```

Open `.env` and set `APP_SECRET_KEY` and `POSTGRES_PASSWORD` to long random values, and `MUSIC_PATH` and `BACKUP_PATH`
to your folders. Then:

```sh
docker compose pull
docker compose up -d
docker compose exec api krill setup-code
```

Open <http://localhost:4747> and create the owner account with that code.

### After that

- **Changing files is off at first.** Krill starts in read-only mode. Turn it off in Settings when you have a backup of
  your music.
- **Away from home,** use HTTPS, for example Tailscale Serve in front of port 4747. The
  [full guide](docs/install.md) shows how. Krill warns you when a connection isn't encrypted.
- **To update,** run **Setup Krill** again, or `docker compose pull && docker compose up -d`. Your settings stay.

<details>
<summary><b>Build it from the source</b></summary>

```sh
git clone https://github.com/c77Xa7/krill.git && cd krill
cp .env.example .env   # then fill it in, as above
docker compose build
docker compose up -d
```

</details>

## Documentation

| Set up | Use | Work on it |
|---|---|---|
| [Install, HTTPS and troubleshooting](docs/install.md) | [Windows app](docs/windows.md) | [Specification](PROJECT.md) |
| [Backups and restore](docs/backups.md) | [Linux app](docs/linux.md) | [Development commands and rules](CLAUDE.md) |
| [Transcoding](docs/transcoding.md) | [Subsonic apps](docs/subsonic.md) | [Performance](docs/perf.md) |
| [Changelog](CHANGELOG.md) | [Share links](docs/share-links.md) | [Releasing](docs/releasing.md) |

**Built with** FastAPI and PostgreSQL on the server, React and TypeScript on the web, and Tauri for the Windows and
Linux apps.

## Help and ideas

Something broken? [Open an issue](https://github.com/c77Xa7/krill/issues), and leave out passwords and setup codes.
Ideas are welcome there too, or from **Settings → Feature Requests** in the app. If Krill is useful to you, you can
[donate on Ko-fi](https://ko-fi.com/krillfm).

## Licence

Copyright (C) 2026 c77Xa7. Krill's server, web app and desktop apps (Windows and Linux) are free software under the
[GNU Affero General Public License, version 3](LICENSE). If you give out a changed version, or run one that other
people use, you must offer them its source code. The Android app is not covered: it is separate and closed.

<sub>The artists, albums and covers in these pictures are made up. Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright)
contributors. Krill is its own project: it isn't made, backed or approved by Plex or MusicBee, and those names belong to
their owners.</sub>
