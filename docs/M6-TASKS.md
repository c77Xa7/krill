# Krill M6: Playback — Task List

Goal: play music in the browser (and later the Windows app) with gapless playback, ReplayGain, a queue, play history, scrobbling and lyrics.

Prerequisites: M5 complete.

## T6.1 Streaming
- Short-lived signed stream URLs (HMAC, bound to user and track, expiring); HTTP range requests; correct content types; IDs only.

**Acceptance:** Expired or tampered URLs are rejected; seeking works on all formats.

## T6.2 Player interface and queue
- One TypeScript `Player` interface (load, play, pause, seek, next, previous, queue operations, events) that all UI uses, so a native engine can be added in M10/M11 without UI changes.
- Queue model: add, play next, remove, reorder, clear, shuffle, repeat (off, all, one); persists across reloads per device.

**Acceptance:** Shared queue tests run against a fake engine.

## T6.3 Web engine
- Web Audio based engine with gapless playback (pre-load and schedule the next track).
- ReplayGain: off, track, album; pre-amp; clipping protection.
- Volume and mute.
- Shows "Original · FORMAT" source label (transcoding arrives in M9).

**Acceptance:** Gapless test album plays without gaps; ReplayGain levels verified in unit tests.

## T6.4 Player UI
- Player bar and now-playing view (DESIGN.md), Queue tab with drag reordering, Media Session API for OS media keys and browser media controls.

**Acceptance:** Media keys work in Chrome and Edge; queue reorder works.

## T6.5 Play history and counts
- Count a play after half the track or 4 minutes, whichever is first; count a skip when skipped early.
- Updates go through the personal metadata service; when play counts are stored in files, writes are batched rather than written on every play.

**Acceptance:** Rules unit-tested; storage modes respected.

## T6.6 Scrobbling
- ListenBrainz (user token) and Last.fm (authorisation flow); off by default; queued and retried when offline.

**Acceptance:** Tested against mocked services.

## T6.7 Lyrics
- Read embedded lyrics (ID3 `USLT`/`SYLT`, Vorbis `LYRICS`, MP4) and sidecar `.lrc` files; synced highlighting; Lyrics tab.

**Acceptance:** Synced and unsynced fixtures display correctly.

## Out of scope
Transcoding, Subsonic, native apps.
