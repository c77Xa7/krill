# Windows app

Krill for Windows is the Krill web app inside a [Tauri](https://tauri.app) shell, using the
WebView2 runtime that comes with Windows. It plays through the same web player as the browser,
and adds what a browser tab cannot do well:

- media keys and the Windows media controls (the volume / media overlay, the lock screen and
  Bluetooth headphones), through WebView2's Media Session support;
- a device token kept in **Windows Credential Manager**, so you stay signed in;
- a window that opens where and as large as you left it, with the web app's layout for that size (narrow:
  the phone's, with the tabs at the bottom), and the browser's zoom keys (Ctrl and +, - or 0);
- one window only: starting Krill again brings the open window forward;
- optional **Start with Windows** and **Minimise to the notification area**;
- update notices from your own Krill server.

[Krill for Linux](linux.md) is built from the same code.

Supported: Windows 11 and Windows 10 22H2, 64-bit (x64). Windows 10 is best effort.

## Get the installer

Download [Krill-Windows-App.exe](https://github.com/c77Xa7/krill/releases/latest/download/Krill-Windows-App.exe), the same file
as `Krill_<version>_x64-setup.exe` on the [release page](https://github.com/c77Xa7/krill/releases/latest), or build it yourself
(below).

The installer is **not signed**. Windows SmartScreen therefore shows "Windows protected your PC"
when you open it: choose **More info**, then **Run anyway**. Your browser may also call the
download uncommon; keep it. Code signing can be added later (it needs a certificate, which is
never stored in this repository).

### Build it yourself

You need [Rust](https://rustup.rs) (stable, MSVC), the Visual Studio C++ Build Tools with the
Windows SDK (the "Desktop development with C++" workload), Node.js 22 and pnpm. From the
repository root:

```
pnpm install
pnpm --filter @krill/windows build     # builds web/ and the installer
```

The installer is `apps/windows/src-tauri/target/release/bundle/nsis/Krill_<version>_x64-setup.exe`.
Checks, from `apps/windows/src-tauri`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`,
`cargo test`. `pnpm --filter @krill/windows dev` runs the app against the Vite dev server.

## Install

1. Open `Krill_<version>_x64-setup.exe` (see SmartScreen above). It installs into
   `C:\Program Files\Krill` for everyone on the PC, so Windows asks for administrator rights, also for
   an update. If WebView2 is missing (rare on Windows 10), the installer downloads it.
2. Start Krill, enter your server address and sign in.

### Server address and HTTPS

An address without a scheme becomes `https://`. An `http://` address works only after you press
**Connect anyway over HTTP** under the "Insecure connection" warning, and the warning banner
then stays at the top of the app. Over plain HTTP anyone on the network can read your password,
your device token and your music. Certificates from your own certificate authority work once the
CA is in the Windows certificate store (Trusted Root Certification Authorities).

### Sign-in and the device token

Signing in creates a **device token** named "Krill for Windows" and ends the short session. The
token and the server address are stored in Windows Credential Manager (Control Panel → Credential
Manager → Windows Credentials, entry `device-token.io.github.c77xa7.krill`); the app's page keeps
the token only in memory. Signing out deletes the entry and revokes the token on the server;
Settings → Apps and devices on any device lists and signs out the PC too.

**Settings → Profiles and Sign-In** can turn on Windows Hello (fingerprint, face or the PC's PIN) in
place of Krill's password or PIN (decision 191). It is a passkey of this PC for the app itself, apart
from one made in a browser.

## Settings → Windows app

- **Start with Windows:** Krill starts minimised when you sign in to Windows (an entry under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, which Task Manager → Startup apps also
  shows).
- **Minimise to the notification area:** minimising hides Krill next to the clock and the music
  keeps playing. Click the Krill icon there (or right-click → **Show Krill**) to bring it back;
  **Quit Krill** ends it. With the setting off there is no tray icon.
- The installed version, and **Download update** when the server offers a newer one.

Closing the window quits Krill (and stops the music).

## Updates

**Settings → Version History → Updates → Check for updates** asks GitHub for the newest release and offers it. Krill also
asks when it opens, unless **Check for updates when Krill opens** is off there. Your own Krill server can hand out the
installer too:

1. Download the newer installer (above) and copy it, **keeping its name**
   `Krill_<version>_x64-setup.exe`, into the server's data folder under `downloads`
   (`<data dir>/downloads/`; `/data/downloads` in the container).
2. The server serves the newest one at `/download/windows.exe` and lists it on the public
   `/download` page. `GET /api/apps/windows` is the update manifest the app reads.
3. Krill for Windows shows "Krill for Windows <version> is available" when it starts, and
   **Download update** in Settings → Version History. Both open the installer in your browser; run it and it
   upgrades Krill in place. Your settings (stored under `%LOCALAPPDATA%\io.github.c77xa7.krill`)
   and the device token are kept.

The app carries its own copy of the web pages: a change to the web app reaches it with the next installer, so
every finished update is a release (docs/releasing.md).

The app and the installer take their version from `"version"` in `apps/windows/package.json`,
which `python scripts/release.py bump 0.2.0` sets with every other version (docs/releasing.md).
A tagged release (`v0.2.0`) builds the installer and attaches it to the GitHub Release. A higher
version installs over a lower one.

## Uninstall

Settings → Apps → Installed apps → Krill → Uninstall. Tick "Delete the application data" in the
uninstaller to remove the settings too; the Credential Manager entry goes when you sign out (or
remove it there by hand).

## Test steps before a release

Use a server with the generated test library, not your real music, until you are happy with the
results. Run them on Windows 11 and on Windows 10 22H2 (x64).

### Install and sign in (T12.1)

- [ ] Install from the CI artifact; SmartScreen warns as described; the app starts.
- [ ] Connect to the server over HTTPS and sign in. Settings → Apps and devices lists
      "Krill for Windows". Credential Manager has the entry above.
- [ ] Quit and start Krill again: you are still signed in.
- [ ] Connect to an `http://` address: the warning appears, **Connect anyway over HTTP** works and
      the yellow banner stays.
- [ ] Sign out: the Credential Manager entry is gone and the device disappears from Apps and
      devices.
- [ ] A link to another site (for example the download page link in Settings) opens in your
      browser, not inside Krill.

### System integration (T12.2)

- [ ] Play an album. The keyboard's play/pause, next and previous keys control Krill, also while
      another window has focus.
- [ ] The Windows media overlay (press a volume or media key; on Windows 11 also the quick
      settings media panel) shows the track, artist and cover, and its buttons pause, play, skip
      and go back. The lock screen (Windows + L) shows it too.
- [ ] Bluetooth headphones' play/pause button controls Krill.
- [ ] Start Krill a second time: no second window; the first comes to the front (also when it
      was minimised or hidden in the tray).
- [ ] Turn on **Start with Windows**, sign out of Windows and back in: Krill starts minimised.
      Turn it off again; Task Manager → Startup apps no longer lists it.
- [ ] Turn on **Minimise to the notification area** and minimise: Krill leaves the taskbar, the
      tray icon appears and the music keeps playing; media keys still work. Click the icon: the
      window is back. Turn the setting off: the tray icon goes.
- [ ] Transcoding: with the policy "Always", the player shows the Transcoded label.
- [ ] With a Chromecast on the network: the cast button lists it by name. Pick it while a track plays: the
      music goes on there from the same place; pause, seek, volume, skip and the next track work from Krill.
- [ ] **Exclusive output** with a DAC, its own volume down first: a 44.1 kHz and a 96 kHz track play, the line in
      Settings and the DAC show the right rate, an album plays without gaps, pause lets another program play,
      media keys and the Windows overlay work, and unplugging the DAC pauses the music.
- [ ] Play a radio station while casting. Press the cast button again: casting stops on the device and
      Krill is paused where it was.

### Installer and updates (T12.3)

- [ ] Change some settings (theme, accent, volume, minimise to tray) and leave something in the
      queue.
- [ ] Build or download version 0.1.1 (raise `"version"` in `apps/windows/package.json`), copy
      the installer into the server's `downloads` folder. Start Krill 0.1.0: the update notice
      appears; Settings shows **Download update**.
- [ ] Run the new installer over the old one: Krill upgrades in place (one entry in Installed
      apps, version 0.1.1), you are still signed in, and the settings and queue are kept.
- [ ] The public `/download` page offers the Windows installer.

## How it fits together

- `apps/windows/src-tauri/src/lib.rs`: the app: plugins (single instance first, autostart,
  opener, window state), the tray icon and minimise-to-tray, and the commands the web app calls
  (`get_session`, `set_session`, `set_minimise_to_tray`).
- `apps/windows/src-tauri/src/session.rs`: the server address and device token in Credential
  Manager (the `keyring` crate), with unit tests.
- `apps/windows/src-tauri/tauri.conf.json`: window, WebView2 flags
  (`--enable-features=HardwareMediaKeyHandling` turns on media keys and the Windows media
  controls; `--autoplay-policy=no-user-gesture-required` lets a media key start playback), and
  the NSIS installer. `dragDropEnabled` must stay off: Tauri's own drop handling takes the web
  app's drag and drop away on Windows. To look inside a running copy, build one with
  `--remote-debugging-port` added to those flags; the environment variable for it is ignored.
- `apps/windows/src-tauri/capabilities/default.json`: what the bundled page may call. The Krill
  server is only fetched, never loaded into the window, so its content cannot call these.
- `web/src/lib/desktop.ts` and `web/src/features/settings/desktop-section.tsx`: the TypeScript
  side. The app's own page is `http://tauri.localhost` (a local, secure context, so the HTTP
  warning only looks at the server address); the server allows it through CORS.

## Cloudflare Access

For a server behind Cloudflare Access (its login page), type the server's address as usual. Krill sees
the login page and offers **Log in with your browser**: your default browser opens it, you log in, and
Krill goes on by itself. Then sign in to Krill.

- In the Access application, **Advanced settings → Cross-Origin Resource Sharing (CORS) settings →
  Bypass options requests to origin** must be on. A policy or
  service token for the app is not needed: you are the one who logs in.
- When the login ends, a bar at the top offers it again; nothing new loads until then. How long it lasts is
  the application's **Session Duration** (24 hours unless you change it, at most a month).
- Leave Access's **Binding Cookie** off: it ties the login to the browser that made it.

It works like Cloudflare's own `cloudflared access login`. The browser gets a public key made for that one
login, and Cloudflare's relay (`login.cloudflareaccess.org`) hands over the application's token encrypted
for it. Before that, Krill checks Cloudflare's signature on which application stands in front of the address,
so another server cannot ask for your login to something else. The token is kept in Windows Credential
Manager (`access-pass`), never shown to the web app, and sent only to that server over HTTPS. It goes when
you sign in to another server. The code is `apps/windows/src-tauri/src/access.rs`.

## Casting

The cast button lists the Chromecasts and speakers with Chromecast built in on this network (decision 185).
Windows' own search and, while the list is open, one by Krill find them, neither needing a firewall rule. If neither gets an answer, Krill tries each address
next to the PC's own (this finds no speaker groups). An empty list shows what each search saw. The PC must be on the same network, and Settings →
Playback → Chromecast must be on. The device fetches the music itself, so it must be able to reach the
server's address or the Shared Links public address (docs/install.md, "Casting to a Chromecast"). The code is
`apps/windows/src-tauri/src/cast/` (`discovery`, `search`, `link`, `protocol`) and `web/src/features/player/cast-desktop.ts`.

## Exclusive output

**Settings → Playback → Exclusive output (WASAPI)** sends music straight to the sound device, past Windows'
mixer, at each track's own sample rate (decision 242). Choose the device under it, or leave it on Windows' default
output. The line below the choice says what the device gets, for example "Playing on My DAC: 96 kHz, 24-bit".

- Other programs are silent on that device while music plays. Pause, and they can use it again.
- At full volume with ReplayGain off, every sample arrives as it is in the file. The equalizer and crossfade
  don't apply.
- What the device doesn't take, and Opus files, play the ordinary way; Krill says so once. If that happens
  with every track, look at the device's properties in Windows, under **Advanced**: "Allow applications to take
  exclusive control of this device" must be on.
- The code is `apps/windows/src-tauri/src/audio/` (`source` downloads, `decode`, `engine` plays, `wasapi`, `keys`
  for the media controls) and `web/src/features/player/exclusive.ts`.

## Known limits

- Exclusive output was checked against a pretend device written for the test, and in the app up to opening the
  device; not with a real one (test steps above).

- Casting was checked against a pretend Chromecast written for the test, not a real one (test steps above).
  After Krill is closed, the track that is playing on the device plays to its end and Krill does not rejoin it.
- Ctrl-click and middle-click on a link inside Krill do nothing: the app has no tabs.
- Behind a Cloudflare Access login you log in again when Access's session ends (below).
- The developer ran the app on Windows Server 2022, not on Windows 10 or 11: sign-in, the
  Credential Manager entry, a restart staying signed in, playback, Start with Windows (the Run
  entry), minimise to tray, single instance and sign-out worked there. The media keys and the
  Windows media overlay could **not** be checked (that machine has no running audio service, and
  even Microsoft Edge registered no media session there), and the installer was installed, run and
  removed there, but not used to upgrade an older version. The test steps above cover those.
- `HardwareMediaKeyHandling` is a WebView2 browser flag; Microsoft documents such flags as
  subject to change. If a WebView2 update breaks media keys, the fallback is a native media
  session in Rust (Windows `SystemMediaTransportControls`).
- No taskbar thumbnail buttons (play/pause and skip under the taskbar preview): Tauri has no
  API for them, and the Windows media overlay offers the same controls.
- The installer is unsigned (SmartScreen warning) and there is no automatic background update:
  you run the newer installer yourself when the app tells you.
- Downloads for offline use are Android only.
