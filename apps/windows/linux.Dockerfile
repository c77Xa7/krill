# Builds Krill for Linux (docs/linux.md). Ubuntu 22.04, the oldest system with WebKitGTK 4.1: what is built
# here also runs on newer ones. What does not come from Ubuntu is an exact version with its checksum (decision 217).
FROM ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file git wget xdg-utils pkg-config desktop-file-utils patchelf \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libxdo-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav \
      gstreamer1.0-pulseaudio gstreamer1.0-tools libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
      dbus-x11 gnome-keyring xvfb xauth x11-utils openbox imagemagick xdotool \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/root/.cargo/bin:$PATH
RUN cd /tmp \
 && curl -fsSLo node.tar.gz https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.gz \
 && echo "041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463  node.tar.gz" | sha256sum -c - \
 && tar -xzf node.tar.gz -C /usr/local --strip-components=1 --no-same-owner \
 && curl -fsSLo rustup-init https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-unknown-linux-gnu/rustup-init \
 && echo "dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13  rustup-init" | sha256sum -c - \
 && chmod +x rustup-init && ./rustup-init -y --profile minimal -c rustfmt,clippy --default-toolchain 1.101.0 \
 && rm node.tar.gz rustup-init \
 && npm install -g @tauri-apps/cli@2.13.0
# The AppImage tools, where Tauri 2.13.0 looks before it downloads them unchecked: look at its linuxdeploy.rs when
# Tauri changes. The runtime becomes part of the app.
RUN T=/root/.cache/tauri GH=https://github.com \
 && mkdir -p $T/linuxdeploy-07333c6-x86_64 $T/linuxdeploy-plugin-appimage-x86_64 && cd $T \
 && curl -fsSLo AppRun-x86_64 $GH/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64 \
 && curl -fsSLo linuxdeploy-07333c6-x86_64/linuxdeploy-07333c6-x86_64.AppImage \
      $GH/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-x86_64.AppImage \
 && curl -fsSLo linuxdeploy-plugin-appimage-x86_64/linuxdeploy-plugin-appimage.AppImage \
      $GH/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/1-alpha-20250213-1/linuxdeploy-plugin-appimage-x86_64.AppImage \
 && curl -fsSLo appimage-runtime $GH/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 \
 && printf '%s  %s\n' \
      f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f AppRun-x86_64 \
      36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62 linuxdeploy-07333c6-x86_64/linuxdeploy-07333c6-x86_64.AppImage \
      992d502a248e14ab185448ddf6f6e7d25558cb84d4623c354c3af350c25fccb3 linuxdeploy-plugin-appimage-x86_64/linuxdeploy-plugin-appimage.AppImage \
      2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d appimage-runtime | sha256sum -c - \
 && chmod +x AppRun-x86_64 */*.AppImage
ENV LDAI_RUNTIME_FILE=/root/.cache/tauri/appimage-runtime
# AppImage tools unpack themselves: a container has no FUSE
ENV APPIMAGE_EXTRACT_AND_RUN=1 CARGO_TARGET_DIR=/target
WORKDIR /src
