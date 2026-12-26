# Linux app

Krill for Linux is the same app as [Krill for Windows](windows.md), built from the same code: the web
app in a [Tauri](https://tauri.app) shell, here on WebKitGTK with GStreamer for the sound. What the
Windows page says about addresses, sign-in, casting and settings holds here too, except for the
differences below.

## Install

- **Ubuntu 22.04, Debian 12, Mint 21 and later** (64-bit, x86): `Krill_<version>_amd64.deb`. Open it with the
  software installer, or run `sudo apt install ./Krill_<version>_amd64.deb`. A newer package installs
  over the old one.
- **Other 64-bit systems:** `Krill_<version>_amd64.AppImage`. Allow it to run as a program (file
  properties, or `chmod +x`), then open it. It needs FUSE 2 (`libfuse2`), or start it with
  `--appimage-extract-and-run`.

The files are on the release page. Your own server offers them at `/download` once they are in its
downloads folder: `docker compose cp <file> api:/data/downloads/`. The app says when that folder
has a newer version.

## Differences from Windows

- The device token is called "Krill for Linux" and is kept in the desktop's keyring through the Secret
  Service (GNOME Keyring, KWallet, KeePassXC). Without one, the app cannot keep you signed in.
- **Cloudflare Access:** a server behind an Access login cannot be reached from the app, because
  WebKitGTK gives no way to add the pass to the page's requests. Use a browser, or reach the server
  another way, such as Tailscale.
- **Biometrics:** none; WebKitGTK has no passkeys. Use a password or PIN.
- **Minimise to the notification area** needs a desktop that shows such icons. GNOME does not without an
  extension; starting Krill again brings the window back.
- AAC and some other formats need `gstreamer1.0-libav`, which the .deb recommends and `apt` installs
  with it by default.

## Build it yourself

The build runs in a container of Ubuntu 22.04, so that the app also runs on older systems. From the
repository root:

```
pnpm install
pnpm --filter @krill/web build
docker build -t krill-linux-build - < apps/windows/linux.Dockerfile
docker run --rm -v "$PWD:/src" -v krill-linux-target:/target -w /src/apps/windows krill-linux-build \
  tauri build --config '{"build":{"beforeBuildCommand":""}}'
```

The packages are then in the volume `krill-linux-target`, under `release/bundle/`; with
`-e CARGO_TARGET_DIR=/src/apps/windows/src-tauri/target` they land in that folder instead. The same
container runs the checks, from `/src/apps/windows/src-tauri`: `cargo clippy --locked --all-targets -- -D
warnings` and `cargo test --locked`.

`tauri.linux.conf.json` holds what differs from the Windows build; Tauri merges it by itself.
