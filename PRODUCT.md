# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(One React codebase also ships inside a Tauri Windows shell and a Capacitor Android shell; their design language follows docs/DESIGN.md, not native OS styling.)

## Users

One owner (v1 is single-user). They run Krill on a machine of their own, reach it over HTTPS, and use it to manage and play a large music library. They use it from a desktop browser or the Windows app for library work (tagging, rating, organising), and from an Android phone and Android Auto for listening.

## Product Purpose

Krill is a self-hosted music library manager and player. It indexes a music folder, edits tags and ratings safely, organises files, builds playlists, and plays the library on every device the owner uses. Success means the owner can use one server for library work and for listening everywhere, without ever losing or corrupting a file.

## Positioning

MusicBee-grade control over tags, ratings and files, combined with Plexamp-style playback across browser, Windows, Android and Android Auto, from one self-hosted server. Files are the source of truth, and nothing touches a file without a dry-run the owner has reviewed and approved.

## Operating Context

- Server: Docker, on Windows (Docker Desktop, WSL2, music on NTFS drives) or Linux, port 4747.
- Access: Tailscale Serve HTTPS (recommended); plain HTTP allowed with a visible warning.
- Every client asks for the server URL at first launch.
- Coming from MusicBee: ratings, play counts and playlists are imported from its iTunes XML export.

## Capabilities and Constraints

See PROJECT.md for the full specification. Durable constraints for design work:
- Clients never send file paths; everything is referenced by ID.
- Every file change is logged, previewed as a dry-run, approved, and undoable.
- Transcoding is optional and must always be visibly labelled.
- The AI assistant proposes only; approval happens in the user's own client.
- Large libraries: tables are virtualised and filtered server-side.
- Open: rating tag conventions, default storage modes (M2); final screen look (approved at M3 style guide).

## Brand Commitments

- Name: Krill. Licence: AGPL-3.0.
- Visual world is pinned by docs/DESIGN.md (modern post-brutalism, dark and light modes, a user-chosen accent per mode, Space Grotesk / Inter / JetBrains Mono, self-hosted fonts).
- The accent stays restrained: it marks the primary action and active state, not decoration.

## Evidence on Hand

No real library content in the repo. Use the generated test library (`scripts/make_test_library.py`) for demo data and label it synthetic. No logos or artwork exist yet.

## Product Principles

1. No write without a way back.
2. Show the truth: format, bitrate, transcoding and pending changes are always visible.
3. Fast at scale: a 100k-track library must feel as quick as a small one.
4. One owner, many devices: settings and look follow the user.

## Accessibility & Inclusion

WCAG AA text contrast in both modes; accent foreground computed for contrast; accent never the only signal; full keyboard navigation; respect prefers-reduced-motion.
