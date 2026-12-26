# Krill for Windows

Tauri shell around the web app (`web/`), with the device token in Windows Credential Manager,
media keys through WebView2, single instance, start with Windows and minimise to tray.
Build, install, updates and owner tests: [docs/windows.md](../../docs/windows.md).

```
pnpm --filter @krill/windows build   # web/ plus the NSIS installer (needs Rust + MSVC build tools)
pnpm --filter @krill/windows dev     # against the Vite dev server
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

Rust sources: `src-tauri/src/`.
