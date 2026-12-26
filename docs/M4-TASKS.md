# Krill M4: Batch Editing and Organisation — Task List

Goal: change many tracks at once, organise files into folders from tags, manage cover art, get MusicBrainz suggestions, and find problems with health reports. Every change previews as a dry-run first.

Prerequisites: M3 complete.

## T4.1 Change plans (shared foundation)
- A generic **change plan** entity: a stored, unapplied list of file changes (tag edits, rating writes, renames, moves, art changes) with old and new values, a source (batch, organiser, MusicBrainz, import, assistant), and a status.
- Plans are applied only by an explicit approval from the user's session, then run as a job through the safe writer, with change log and undo.
- Before applying, revalidate each file (modified time and hash); drop changed files and report them.
- This entity is reused by M5 (MusicBee import) and M7 (AI proposals).

**Acceptance:** Plans can be created, partially approved, edited, rejected and applied; revalidation tested.

## T4.2 Dry-run review UI
- Dialog showing every affected item with old and new values, include/exclude per item, editable new values, totals, and Approve / Reject.

**Acceptance:** Large plans (5,000 items) stay responsive; partial approval works.

## T4.3 Batch tag editing
- Operations: set, clear, find and replace (plain and regex), case conversion, renumber tracks, copy one field to another.
- Applied to a selection or a filter.

**Acceptance:** Each operation tested across formats; results match the dry-run exactly.

## T4.4 File organiser
- Pattern language with tokens such as `{albumartist}`, `{album}`, `{year}`, `{disc}`, `{track:02}`, `{title}`, `{ext}`, with fallbacks for missing values.
- Windows filename rules (PROJECT.md 4.3), collisions, long paths, case-only renames done in two steps on case-insensitive drives.
- Moves sidecar files (images, `.lrc`); optional cleanup of empty folders.
- Move log and undo; locked files reported.

**Acceptance:** Fixtures with Windows-illegal names and collisions produce valid, predictable results; undo restores original paths.

## T4.5 Cover art editing
- Set art from an upload (type and size limits), from a folder image, or from MusicBrainz/Cover Art Archive suggestions; optionally save `cover.jpg` to the folder.
- Embedding goes through the safe writer; thumbnails refresh.

**Acceptance:** Art changes appear in plans, apply, and undo correctly.

## T4.6 MusicBrainz suggestions
- Client using the job queue, limited to 1 request per second, with a User-Agent of the form `Krill/<version> ( <contact> )`; contact set in settings.
- Look up releases and recordings by existing IDs, or by artist, album and track count.
- Results become change plans; never applied automatically. On by default; switchable.

**Acceptance:** Rate limit enforced in tests (mocked API); suggestions appear as plans.

## T4.7 Library health reports
- Duplicates (by audio hash), missing tags (configurable fields), missing art, inconsistent album artists, mixed years within an album, missing track numbers, scan errors.
- Each finding links to a fix (batch edit or organiser) through a change plan.

**Acceptance:** Deliberate problems in the test library are all reported.

## Out of scope
Playlists, playback, AI.
