# Krill M1: Scan — Task List

Goal: Krill reads every music file into its database and lets the owner browse by folder, album and artist. **Nothing is written to music files in this milestone.**

Prerequisites: M0 complete.

## T1.1 Library roots
- API and settings UI to add, rename and remove library roots (paths inside the container, under the music mount).
- Validate that a root exists, is readable, and does not overlap another root.
- Removing a root removes its tracks from the index only, never files.

**Acceptance:** Roots can be added and removed; invalid and overlapping roots are rejected with clear messages; tests cover validation.

## T1.2 Library schema
- Alembic migration for `library_roots`, `tracks`, `albums`, `artists` (derived), `scan_runs`, `scan_errors`.
- Track columns as in PROJECT.md 5.1, `tags` JSONB with GIN index, `audio_hash`, full-text search vector, unique (library_root_id, relative_path).
- Multi-value fields (artists, genres) stored as arrays and in JSONB.

**Acceptance:** Migration applies and rolls back cleanly; model tests pass.

## T1.3 Tag reader
- One reader module using mutagen that normalises MP3 (ID3v2.3/2.4), FLAC, M4A/AAC/ALAC, OGG Vorbis and Opus into a common model.
- Reads: all text tags including custom ones, multi-value fields, track/disc numbers and totals, MusicBrainz IDs, ReplayGain, compilation flag, lyrics presence, embedded art presence.
- Technical info: duration, bitrate, sample rate, bit depth, channels, codec.
- Unreadable or corrupt files produce a scan error, never a crash.

**Acceptance:** Every file in the generated test library reads with the expected values; corrupt-file fixtures produce scan errors.

## T1.4 Audio hash
- Hash of the audio stream only, excluding tags (for example ffmpeg copying the audio packets to an MD5 output, or a mutagen-based approach that skips tag blocks; choose and document).
- Computed in a background job after the file is first indexed, because hashing is slow on HDDs and Windows drives.

**Acceptance:** Changing tags on a test file (directly with mutagen in the test) leaves the hash unchanged; changing audio changes it.

## T1.5 Scanner
- Full scan and incremental scan (compares modified time and size).
- Detects new, changed, removed and moved files; a move is a removal plus a new file with the same audio hash, and keeps the track's ID, history and playlist entries.
- Batched database writes; progress reported through the job system; cancellable; resumable after a restart.
- Skips hidden and system files; configurable list of audio extensions.

**Acceptance:** Tests cover add, change, remove, rename and move; a cancelled scan can resume; progress is visible.

## T1.6 Scheduled rescans and watcher
- Scheduled incremental rescan, default every 15 minutes, configurable; "Rescan now" in the UI.
- Optional file watcher (off by default), documented as unreliable for changes made on the Windows side.

**Acceptance:** Scheduled rescans run on time and pick up changes; the watcher can be enabled and works on a Linux test folder.

## T1.7 Album grouping
- Implement the rules in PROJECT.md 5.2 (album artist + album title + MusicBrainz release ID; fallbacks; compilations; multi-disc).
- Record inconsistencies for later health reports instead of silently merging.

**Acceptance:** Test library albums group as expected, including the deliberate compilation, multi-disc and inconsistent cases.

## T1.8 Cover art (read only)
- Extract embedded art and folder images (`cover.jpg`, `folder.jpg`, and so on, configurable).
- Generate cached thumbnails (for example 96, 256, 512 px) in the app-data volume.
- Serve art by track or album ID only.

**Acceptance:** Albums with embedded and folder art show thumbnails; albums without art return a placeholder.

## T1.9 Browse API
- Paged endpoints for folders, albums, artists and tracks; IDs only, no paths accepted from clients.
- Basic sorting; full filtering comes in M3.

**Acceptance:** API tests cover paging and ID-only access; attempts to pass paths are rejected.

## T1.10 Minimal UI
- Settings: library roots, scan schedule, "Rescan now", scan status and error list.
- Simple folder, album and artist browsing using default shadcn styling (full design arrives in M3).

**Acceptance:** The owner can add a root, run a scan, watch progress and browse the result.

## T1.11 Scale test
- Script that generates a large fixture (for example 10,000 small files made by copying test clips with varied tags).
- Measure full and incremental scan times and record them in `docs/perf.md`.

**Acceptance:** Incremental rescan of 10,000 unchanged files completes without re-reading tags; timings recorded.

## Owner checkpoint
- Mount the real music folder **read-only** (`:ro` in Compose) and run a first scan. Report the track count, scan time and any scan errors. This is safe: M1 never writes to files.

## Out of scope
Tag writing, ratings, filtering UI, playback.
