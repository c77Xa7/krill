# Install Krill on Windows Server

This guide installs Krill from scratch on Windows Server 2025 with Docker Desktop, reached over
HTTPS through Tailscale, and walks through the first run, the MusicBee import, the phone and PC
apps, upgrades and troubleshooting. A Hyper-V Linux VM is the fallback if Docker Desktop gives
trouble (at the end). Background on these choices: PROJECT.md 4.1 to 4.3.

Throughout, `D:\Krill` is the folder holding Krill's settings, `D:\Music` the music library and
`E:\Backups\Krill` the backup folder. Use your own paths.

## 1. What you need

- Windows Server 2025 (Windows 11 or 10 work the same way), x64, with virtualisation enabled.
- About 2 GB of RAM for Krill and Postgres, plus Docker Desktop's own.
- The music on local NTFS drives.
- A folder for backups that your normal Windows backup covers, ideally on another disk.
- A Tailscale account (free for personal use) for HTTPS from anywhere.
- An administrator PowerShell for the steps below.

## 2. Docker Desktop

1. Turn on WSL2: `wsl --install --no-distribution`, then restart.
2. Install **Docker Desktop** (docker.com) with the **WSL 2 based engine** (the default). Docker
   does not officially support Docker Desktop on Windows Server; it works on this server, and the
   Hyper-V VM below is the supported fallback.
3. In Docker Desktop **Settings → General**, turn on **Start Docker Desktop when you sign in to
   your computer**. Krill's containers use `restart: unless-stopped`, so they start as soon as
   Docker is running again.
4. **Starting after a reboot.** Docker Desktop runs in a user session, so after Windows Update
   restarts the server, Krill only comes back once that user signs in. To make it unattended,
   sign the user in automatically and lock the screen:
   - Use Microsoft Sysinternals **Autologon** (`autologon.exe`) for the account that runs Docker
     Desktop. It stores the password encrypted in the registry (LSA secret).
   - Lock the session at sign-in: Task Scheduler → Create Task → trigger **At log on** of that
     user → action `rundll32.exe user32.dll,LockWorkStation`.
   Test it: restart the server, wait five minutes without touching it, and open Krill from the
   phone (see the owner checkpoint in docs/M13-TASKS.md).
5. **Music drives.** With the WSL2 engine every Windows drive is available to containers; there
   is no file-sharing list to fill in. Paths are written with forward slashes in `.env`
   (`D:/Music`). Reading Windows drives from Linux containers is slower than native: the first
   full scan of a large library takes a while, and later scheduled scans only compare sizes and
   dates (docs/perf.md).
6. **Antivirus.** Microsoft Defender's real-time scanning slows Docker's disk. Exclude the Docker
   Desktop data folder (`%LOCALAPPDATA%\Docker`) and, if you turn transcoding on, nothing else is
   needed: the transcode cache lives inside Docker's volume.

## 3. Get Krill

Krill's repository and images are private, so sign in to GitHub's container registry once with a
personal access token (classic) that has only the `read:packages` scope:

```powershell
docker login ghcr.io -u <your GitHub user>
```

Make the folder and put two files from the repository (or the release) in it:
`docker-compose.yml` and `.env.example`.

```powershell
mkdir D:\Krill; cd D:\Krill
gh api repos/c77Xa7/krill/contents/docker-compose.yml -H "Accept: application/vnd.github.raw" > docker-compose.yml
gh api repos/c77Xa7/krill/contents/.env.example -H "Accept: application/vnd.github.raw" > .env.example
copy .env.example .env
```

(Or clone the repository and use its root folder; `docker compose build` then builds the image
locally instead of pulling it.)

## 4. Set it up

**The easy way.** Also copy `setup.ps1` and `Setup Krill.cmd` from the repository into `D:\Krill` (leave out
`copy .env.example .env` above), and double-click **Setup Krill.cmd**. It starts Docker Desktop if needed, asks for
the music and backup folders, writes `.env` with random secrets and your time zone, downloads and starts Krill,
shows the setup code and opens the browser. Go on with step 6. To choose without being asked:

```powershell
.\setup.ps1 -Music D:\Music -Backups E:\Backups\Krill -Port 4747
```

Run it again at any time to start or update Krill: it never changes an existing `.env`. It stops, changing nothing,
when a folder is on the network (use step 13), the port is taken, or Docker already has a Krill database whose
`.env` is not in this folder.

**By hand.** Fill in `.env`:

Open `D:\Krill\.env` in Notepad. Never commit or share it.

| Setting | What to put |
|---|---|
| `APP_SECRET_KEY` | A long random value (below). It encrypts stored secrets (OpenRouter key, Subsonic app passwords) and signs stream links. Krill does not start without one, or with the example value. Keep a copy in your password manager: a different key means re-entering the OpenRouter key and Subsonic passwords. |
| `POSTGRES_PASSWORD` | Another random value. Set it before the first start; Postgres keeps the first one. |
| `KRILL_PORT` | `4747` unless that port is taken. |
| `MUSIC_PATH` | `D:/Music` |
| `MUSIC_MOUNT_MODE` | Leave it out (default `rw`). Krill's **read-only mode** in Settings is on for new installs and blocks every write until you turn it off, so keep it on until you have checked a backup. Set `ro` only to lock the folder at the mount; tag edits then fail with "The music folder is read-only for Krill". After changing it, run `docker compose up -d`. |
| `BACKUP_PATH` | `E:/Backups/Krill` (create the folder first). Nightly database dumps and change log exports go here (docs/backups.md). |
| `TZ` | Your time zone, for example `Europe/Berlin`. The nightly backup runs at 03:00 in this zone. |
| `PUID`, `PGID` | Leave at `1000`; Windows drives ignore them. |
| `KRILL_VERSION` | Optional: pin an image version such as `0.2.0` (default `latest`). |
| `LASTFM_API_KEY`, `LASTFM_API_SECRET` | Optional, for Last.fm scrobbling. |

Random values in PowerShell:

```powershell
$b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

## 5. Start it

```powershell
cd D:\Krill
docker compose pull
docker compose up -d
docker compose ps        # api, worker and db should become "healthy" within a minute
```

Open <http://localhost:4747> on the server to check it answers.

## 6. HTTPS with Tailscale Serve

1. Install Tailscale on the server and sign in.
2. In the Tailscale admin console under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. In an administrator PowerShell:
   ```powershell
   tailscale serve --bg 4747
   tailscale serve status
   ```
   Krill is now at `https://<server name>.<tailnet>.ts.net` with a valid certificate, from every
   device signed in to your tailnet. The setting survives reboots.
4. Install Tailscale on the phone and the PCs that use Krill.
5. Optional: block port 4747 from the LAN in Windows Defender Firewall, so Krill is only reached
   over Tailscale. The browser shows a warning banner whenever Krill is used over plain HTTP.

**Casting to a Chromecast.** The cast button (player bar, now playing, radio) appears in Chrome
or Edge on an HTTPS address and in the Windows and Android apps when a Chromecast is on the network. The
Chromecast fetches the music itself from the address you opened Krill with, so that address must
be reachable from the Chromecast. A Tailscale address is not: a Chromecast cannot join the
tailnet. Over plain HTTP Chrome cannot cast at all, and the button says so. While casting,
ReplayGain and the equalizer are off and the TV's own volume applies.

## 7. First run

1. Open the Tailscale address. Krill asks for the server address (it is filled in) and then to
   **create the owner account**. It asks for the setup code, which only someone at the server can
   see: run `docker compose exec api krill setup-code` in `D:\Krill`. Use a long password;
   ten wrong tries lock sign-in for five minutes.
2. **Settings → Library folders → Add folder**, pick the music folder and start a scan. The scan
   runs in the background; **Jobs** shows its progress and any errors.
3. **Settings → Backups**: check there is no warning about the backup folder, then press **Back
   up now** and confirm a `.dump` file appears in `E:\Backups\Krill`.
4. Read-only mode is on: Krill does not change any music file until you turn it off in
   **Settings → Changing files** (the music must also be mounted `rw`, the default; step 4).

## 8. Import from MusicBee

1. In MusicBee, **Edit → Preferences → Library**, turn on **export the library as an iTunes
   formatted xml file**. MusicBee writes `iTunes Music Library.xml` next to its library.
2. In Krill, **Settings → Import from MusicBee → Start a MusicBee import**, and upload that file.
3. Krill matches the tracks, then shows what it would change (ratings, play and skip counts, last
   played, loved, dates added, playlists) as plans to review. Nothing changes until you approve,
   and everything approved can be undone from **History**.

## 9. Phone

Open the server's address in the phone's browser and sign in: Krill has a phone layout.

Krill for Android (offline downloads, Android Auto) will be on Google Play. It is not part of this
repository.

## 10. PC: Krill for Windows or Linux

Copy `Krill_<version>_x64-setup.exe` into `/data/downloads`
(`docker compose cp <file> api:/data/downloads/`; if needed, create the folder first with
`docker compose exec api mkdir -p /data/downloads`), open `/download` on the
PC and run the installer (it asks for administrator rights). It is unsigned, so SmartScreen
warns: **More info → Run anyway**. More: docs/windows.md.

Linux works the same way with `Krill_<version>_amd64.deb` or `.AppImage`: docs/linux.md.

## 11. Upgrade

```powershell
cd D:\Krill
docker compose pull
docker compose up -d
```

Before applying a database migration the api writes `krill-<time>-pre-migration-<revision>.dump`
into the backup folder; if that backup fails, it does not migrate and the api stops (see
Troubleshooting). Read the release notes first: a major version (1.x to 2.x) may ask for a change
to `.env` or `docker-compose.yml`. Then copy the new installer or Linux package into
`/data/downloads` so the apps offer the update.

To go back to the previous version: restore the pre-migration dump (docs/backups.md) and set
`KRILL_VERSION` to the old version before `docker compose up -d`.

## 12. Troubleshooting

| Problem | What to do |
|---|---|
| Krill does not answer after a reboot | Is Docker Desktop running (whale icon)? Is the user signed in (step 2.4)? `docker compose ps` in `D:\Krill`. |
| `api` keeps restarting | `docker compose logs api --tail 50`. "Backup before migrating failed": the backup folder is missing or full; fix `BACKUP_PATH`, or run `docker compose run --rm api krill migrate --no-backup` once you have another backup. |
| `api` keeps restarting: "APP_SECRET_KEY is not set, or still the example value" | Put a random value in `.env` (step 4) and run `docker compose up -d`. Then enter the OpenRouter key, SoundCloud keys and Subsonic app passwords again. |
| Phone cannot connect | Tailscale running on both? `tailscale serve status` on the server. Try the address in the phone's browser. |
| Forgotten password | `docker compose exec api krill reset-password owner` (signs out every device, and ends Subsonic app passwords and API keys). For another profile, the owner sets a new password or PIN in **Settings → Profiles and Sign-In**. |
| Scan errors | **Health** lists files that could not be read; **Jobs** shows failed jobs with their error. |
| "File in use" when writing tags | Another program (MusicBee, Explorer preview) has the file open. Close it and retry; Krill retries a few times by itself. |
| Errors in general | **Jobs → Errors** shows warnings and errors from the server's logs, with details. The full logs are `docker compose logs api worker` and, as JSON, `/data/logs` in the container, which updates keep: `api.log` (with the Android app's notes on playback, `krill.client`), `access.log` (requests) and `worker.log`. |
| Backups fail | **Settings → Backups** shows the error. Check the folder exists and has free space. |
| Slow scans | Expected on Windows drives; see docs/perf.md. Keep the music on local disks. |
| Disk filling up | **Jobs → Storage** shows what uses the space (transcode cache, backups, database). |

## 13. Fallback: Hyper-V Linux VM

Use this if Docker Desktop does not come back reliably after reboots or updates. The VM starts at
boot without anyone signing in.

1. In Hyper-V Manager, create a Generation 2 VM (4 GB RAM, 2 or more CPUs, 40 GB disk) with
   **Ubuntu Server 24.04 LTS**, connected to an external virtual switch. In the VM's settings set
   **Automatic Start Action** to "Always start this virtual machine automatically".
2. In the VM install Docker Engine (docs.docker.com/engine/install/ubuntu) and `cifs-utils`.
3. On Windows, share the music folder and the backup folder (Properties → Sharing) to a local
   user made for Krill, read-write. In the VM mount them, for example in `/etc/fstab`:
   ```
   //SERVER/Music   /mnt/music   cifs credentials=/root/.smb-krill,uid=1000,gid=1000,iocharset=utf8,nobrl,_netdev  0  0
   //SERVER/Backups /mnt/backups cifs credentials=/root/.smb-krill,uid=1000,gid=1000,_netdev  0  0
   ```
   (`/root/.smb-krill` holds `username=` and `password=`, mode 600.) `uid`/`gid` give the files
   to the user Krill runs as (`PUID`/`PGID` 1000).
4. Put `docker-compose.yml` and `.env` in `/opt/krill` as in steps 3 and 4, with
   `MUSIC_PATH=/mnt/music` and `BACKUP_PATH=/mnt/backups`, and start it. Postgres data stays in a
   Docker volume inside the VM, never on the share.
5. HTTPS: either install Tailscale on Windows and forward to the VM
   (`tailscale serve --bg http://<VM address>:4747`), or install Tailscale in the VM and run
   `tailscale serve --bg 4747` there.

Scans over SMB are slower than local disks; the scheduled incremental scans are designed for it.
To move an existing install into the VM: back up on the old stack, then restore that dump in the
VM (docs/backups.md).
