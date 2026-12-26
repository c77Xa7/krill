# Builds Krill for Linux (docs/linux.md). Ubuntu 22.04, the oldest system with WebKitGTK 4.1: what is built
# here also runs on newer ones.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file git wget xdg-utils pkg-config desktop-file-utils patchelf \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libxdo-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav \
      gstreamer1.0-pulseaudio gstreamer1.0-tools libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
      dbus-x11 gnome-keyring xvfb xauth x11-utils openbox imagemagick xdotool \
 && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/root/.cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal -c rustfmt,clippy \
 && npm install -g @tauri-apps/cli@2.13.0
# AppImage tools unpack themselves: a container has no FUSE
ENV APPIMAGE_EXTRACT_AND_RUN=1 CARGO_TARGET_DIR=/target
WORKDIR /src
