# Krill M5: Playlists and MusicBee Import — Task List

Goal: manual and smart playlists, M3U import and export, and importing the owner's MusicBee data.

Prerequisites: M4 complete (change plans).

## Owner checkpoint before T5.5
- In MusicBee, enable the iTunes-format XML library export (Edit > Preferences > Library) and provide the exported file.

## T5.1 Playlists
- Manual playlists: create, rename, delete, add, remove, reorder; duplicates allowed in a playlist; per user.

**Acceptance:** API tests cover all operations; ordering is stable.

## T5.2 Smart playlists
- Defined by a saved filter plus sort and optional limit; evaluated live; rules can use play count, last played, rating and loved.

**Acceptance:** Smart playlists update as data changes.

## T5.3 Playlist UI
- Playlists in the nav and Playlists view; playlist page; drag-and-drop reordering (dnd-kit); add to playlist from selection and context menu.

**Acceptance:** Owner can build and reorder playlists entirely with mouse or keyboard.

## T5.4 M3U and M3U8
- Import: relative and absolute paths, Windows paths with prefix mapping, unmatched report.
- Export: UTF-8, choice of relative or absolute paths, `#EXTINF` lines.

**Acceptance:** Round trip export then import gives the same playlist; unmatched entries reported.

## T5.5 MusicBee import wizard
- Upload the iTunes-format XML; parse with `plistlib`.
- Detect the common Windows path prefix and map it to a library root.
- Match by mapped path, then by artist, album, title and duration for review; report unmatched.
- Import ratings (0–100, half stars), play count, skip count, last played, date added, loved if present, and playlists.
- Conflict policy: take MusicBee's (default), keep Krill's, or keep higher play count and latest last played.
- Values follow storage modes; any file writes go through a change plan with dry-run.
- Re-running applies only differences.

**Acceptance:** Tested with a synthetic MusicBee-style XML fixture; dry-run numbers match the applied result; re-run is a no-op.

## Out of scope
Playback.
