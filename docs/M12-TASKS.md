# Krill M12: Windows App — Task List

Goal: a Windows desktop app wrapping the web app with system integration.

Prerequisites: M11 complete. Windows 11 and Windows 10 22H2, x64.

## T12.1 Tauri scaffold
- `apps/windows`, identifier `io.github.c77xa7.krill`; server URL entry; HTTPS by default with insecure-connection warning; device token in Windows Credential Manager.

**Acceptance:** Installs, connects, logs in.

## T12.2 System integration
- Media keys and Windows media controls (Media Session in WebView2, or a Tauri plugin if needed); taskbar thumbnail buttons if practical; single instance; optional start with Windows; optional minimise to tray.

**Acceptance:** Media keys and the Windows media overlay control playback.

## T12.3 Installer and updates
- Installer (MSI or NSIS). Unsigned builds show a SmartScreen warning; document it (code signing optional later).
- Because the repo is private, updates are served by the Krill server itself (download page and update manifest for the Windows app and Android APK).

**Acceptance:** Installing a newer version upgrades in place; settings kept.

## Out of scope
Hardening.
