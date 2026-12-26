# Krill M2: Tags — Task List

Goal: edit tags, ratings and play statistics, and write them to files safely with a full change log and undo. **This is the first milestone that changes music files.**

Prerequisites: M1 complete.

## Owner checkpoints before starting
1. **Back up the music library.**
2. After T2.0, run the tag inspector on a few files rated in MusicBee (MP3, FLAC, M4A) and share the output, so rating conventions can be confirmed.
3. Confirm or change the default storage modes (PROJECT.md 6.3): rating in Both; loved, play count, skip count and last played in Database.

## T2.0 Tag inspector script
- `scripts/inspect_tags.py <file>...` prints every tag and frame raw (including POPM, RATING and MP4 freeform atoms).
- Read-only.

**Acceptance:** Prints complete tag dumps for all four formats; never modifies files.

## T2.1 Safe writer
- The single module allowed to write music files (`server/app/library/writer.py`).
- Steps: copy to a temp file in the same directory; write tags with mutagen; re-read and verify the intended values; verify the audio hash is unchanged; atomically replace the original; record the new modified time and hash.
- Windows host handling: retry with back-off when the file is locked; report "file in use" instead of failing; never leave temp files behind.
- Respects read-only mode (T2.5).

**Acceptance:** Tests for all formats; interrupted write (simulated failure between temp write and replace) leaves the original untouched; locked-file simulation reports correctly; scanner does not re-process the app's own writes.

## T2.2 Change log and undo
- Every write records old and new values per field (and old cover art bytes when relevant), the source (user, batch, import, assistant), and the job.
- Undo one change, or a whole job; undo goes through the safe writer.
- Undo refuses, with an explanation, if the file changed since.

**Acceptance:** Undo restores exact previous values for all formats; conflict case tested.

## T2.3 Tag editing API
- Edit any field on one track, including custom tags and multi-value fields; validation for numbers, dates and lengths.
- Writes run as jobs; the API returns the job and the updated track when done.

**Acceptance:** API tests cover standard, custom and multi-value fields and validation errors.

## T2.4 Personal metadata service
- Rating (half stars), loved, play count, skip count, last played.
- Storage mode per field: File, Database, Both (PROJECT.md 6.3), with the conflict rule for Both.
- Format conventions: ID3 `POPM` (Windows Media Player convention), Vorbis `RATING` 0–100, MP4 freeform atom; adjust to match the owner's MusicBee files from the checkpoint.
- Changing a mode offers a migration job with dry-run.
- All ratings and statistics changes go through this service.

**Acceptance:** Each mode tested per format; conflict rule tested; migration dry-run lists exact changes.

## T2.5 Read-only mode
- Global setting that blocks every file write at the writer level, with a visible banner in the UI.

**Acceptance:** With read-only on, every write path fails safely and the UI explains why.

## T2.6 UI
- Track details with an editable tag form (basic styling; full design in M3), rating control, loved toggle.
- Change history per track and globally, with undo buttons.
- Settings for storage modes and read-only mode.

**Acceptance:** Owner can edit a tag, see it in history, and undo it.

## Owner checkpoint after
- Test on a **copy** of a few real albums placed in a separate library root, including files rated in MusicBee. Open them in MusicBee afterwards to confirm tags and ratings read correctly there.

## Out of scope
Batch edits, organiser, cover art changes, MusicBrainz.
