# Whole-codebase review, 24 December 2026

Reviewed at commit `eaa32d1`, from the first commit onwards, with Matt Pocock's `code-review` skill. The skill checks two things separately: **Standards** (does the code follow the project's own rules?) and **Spec** (does it do what `PROJECT.md` says?). They are not merged, so some problems appear in both. The codebase was split into four areas with two reviewers each.

- **Checked** means the finding was confirmed a second time in the code after the reviewer reported it.
- **Traced** means the reviewer followed it through the code, but it was not checked a second time.
- **Fixed** means it was fixed afterwards, on the same day. SP17 is fixed for sign-in; share links reached without Cloudflare still share one limit unless `FORWARDED_ALLOW_IPS` is set.
- **Unproven** means part of it still needs a test, a browser or a device.

Almost everything was found by reading, not by reproducing it. Write a failing test before each fix. Paths starting `library/`, `jobs/`, `auth/` and similar are under `server/app/`. Paths starting `features/` are under `web/src/`. Kotlin files are in `apps/android/android/app/src/main/java/io/github/c77xa7/krill/`.

## Standards

### Rule breaks that can affect files or secrets

| # | Finding | Where | Status |
|---|---|---|---|
| ST1 | Undo can trash a song. Internal history markers (`trash`, `convert`, `restore`, `path`, `art`…) share a column with real tag names. Edit a custom tag called `CONVERT`, press Undo, and the file goes to the trash. A tag called `DELETE` can never be undone. | `library/edits.py:36-68`, `library/tags_api.py:33` | Fixed |
| ST2 | An out-of-date Settings page turns "Bypass Krill's trash" back on, or changes read-only mode, because every control saves the whole settings object it loaded earlier. | `features/settings/settings-page.tsx:549` and others, `auto-convert-section.tsx:46`, `library/router.py:147` | Fixed |
| ST3 | The Delete dialog promises undo while the bypass setting is still loading or failed to load. | `features/plans/plan-dialogs.tsx:1230` | Fixed |
| ST4 | Restoring across drives copies straight to the final name. A full disk leaves a cut-off song that blocks another try. The trash copy survives. | `library/writer.py:1046` | Fixed |
| ST5 | A case-only rename has no retry or way back on its second step, so a locked file can stay as a hidden `.krill-mv-…` file. | `library/writer.py:877` | Fixed |
| ST6 | Merging a file moved outside Krill deletes the new row and its history, so an auto-organise move made just before cannot be undone. | `library/jobs.py:481` | Fixed |
| ST7 | Files are replaced, moved or trashed before the history is saved. A crash in between leaves no record. The window is short. | `library/writer.py:636` | Fixed |
| ST8 | Folder clean-up moves leftover files outside the tag-writer module, with no retry for locked files and no history entry. | `library/plans.py:416` | Fixed |
| ST9 | Empty Trash checks for running jobs without a lock, so a delete approved at that moment can lose its files. | `library/router.py:168` | Fixed |
| ST10 | Undoing a plan in read-only mode is accepted, then every item fails. | `library/plans_api.py:215` | Fixed |
| ST11 | One file that cannot be written stops the ratings and play-count job for the files after it. | `library/plays.py:158` | Fixed |
| ST12 | A failed auto-convert plan stops auto-organise for the rest of that scan's new files. | `library/organise.py:447` | Fixed |
| ST13 | Krill starts with a publicly known secret (`change-me`, or `dev-insecure-secret` when unset). Stream links could be forged. The live server does not use either. | `config.py:20`, `.env.example:9` | Fixed |
| ST14 | Request addresses holding the fanart.tv and Last.fm keys can be logged. None were found in the current logs. | `logging.py:85`, `library/pictures.py:263`, `scrobble/service.py:131` | Fixed |
| ST15 | File paths of unreadable files reach the AI provider with "include paths" off. | `library/health_report.py:286`, `assistant/tools.py:405` | Fixed |
| ST16 | A malformed request can have the OpenRouter or SoundCloud secret echoed back to its own sender. | `assistant/router.py:37`, `radio/soundcloud.py:468` | Fixed |

### Other rule breaks

| # | Finding | Where | Status |
|---|---|---|---|
| ST17 | Copying ratings into files and folder clean-up skip the shared progress message, so there is no Cancel or Undo button. | `features/settings/settings-page.tsx:1082`, `folder-cleanup-section.tsx:28` | Checked |
| ST18 | Wrong safety text: "never changes your files", "Krill does not delete files", and "undone from Changes" (the page is called History). | `settings-page.tsx:197, 858`, `plans/health-page.tsx:23`, `auto-convert-section.tsx:69`, `convert-library-dialog.tsx:88` | Checked in part |
| ST19 | Copy buttons for mix links, share links and Subsonic passwords fail over plain HTTP because they skip the shared helper. | `features/radio/mix-parts.ts:24`, `features/share/share-dialog.tsx:96`, `features/subsonic/settings-section.tsx:27` | Checked |
| ST20 | Accent colour is the only sign that shuffle, repeat, equalizer or cast is on. With the Ink accent in light mode, on and off look the same. | `features/player/player-bar.tsx:166` and others | Traced |
| ST21 | Lyrics still glide with Animations set to Off. | `features/player/lyrics-panel.tsx:44` | Traced |
| ST22 | Several touch targets are under 44px, worst the genre Remove button. | `features/radio/fields.tsx:95`, `radio-bar.tsx:51`, `queue-panel.tsx:130`, `sheet-grip.tsx:90`, `color-picker.tsx:68` | Traced |
| ST23 | An `http://` share address is accepted without a warning. | `share/router.py:111` | Unproven |
| ST24 | Transcoding headers are missing or inconsistent on radio and shared ZIP responses. | `radio/router.py:553`, `share/router.py:481` | Checked in part |
| ST25 | Missing tests: New Releases, copying ratings, storage modes, the bypass switch, and most Kotlin classes (`Downloads`, `Sync`, `SessionStore`, `KrillPlayerPlugin` and others). | | Traced |
| ST26 | Business logic sits in route modules that other modules then import. | `radio/router.py`, `share/router.py`, `stream/router.py` | Traced |
| ST27 | The Subsonic version number is a second version source that `scripts/release.py` does not update. | `subsonic/response.py:16` | Traced |
| ST28 | The release docs promise a pull-request dry run the workflow does not have. | `docs/releasing.md:46`, `.github/workflows/release.yml` | Checked |
| ST29 | Settings are fetched outside TanStack Query, and radio bypasses the `Player` interface. | `features/shell/theme-sync.ts:14`, `features/radio/radio-player.ts:35` | Traced |

### Code smells (judgement calls)

- Very large files doing several jobs: `plan-dialogs.tsx` (1,273 lines), `settings-page.tsx` (1,205), `radio/soundcloud.py` (854), `KrillPlayerPlugin.kt` (733), `cast.ts` (511).
- History markers are plain strings compared in four places. A separate `kind` column would fix ST1 at its root.
- Duplicated code: two track tables, `formatBytes` (one copy counts in 1,000s and the others in 1,024s, so sizes differ between screens), `useDebounced`, the encryption helpers, the settings-save helper, and small hand-written stores.
- An AI proposal card shows the model's own title beside Approve. A count and field list worked out by the server would be safer.
- `writer.empty_trash` and `restore_leftovers` lack the assistant guard the other write paths have. No assistant tool reaches them today.
- Unused code: `components/ui/field.tsx`, `tooltip.tsx`, and an Android `FileProvider`.

## Spec

### Can change the wrong thing, or fail to undo

| # | Finding | Where | Status |
|---|---|---|---|
| SP1 | Batch Edit opens on "Set genre" with an empty box, and Apply clears the genre on every selected track. | `features/plans/plan-dialogs.tsx:99, 301`, `library/batch.py:306` | Fixed |
| SP2 | Right-click on an album page acts on selected rows hidden by a column filter. | `features/tracks/local-tracks-table.tsx:224` | Fixed |
| SP3 | Convert Library keeps the options from when counting started, so originals can be trashed after "Delete the originals" is unticked. | `features/settings/convert-library-dialog.tsx:39-50` | Fixed |
| SP4 | Edit Album with both a tag change and a new cover makes two plans from the same starting point. The first changes the files, so the second is refused as "changed since the plan was made". | `features/plans/plan-dialogs.tsx:792`, `library/plans.py:276` | Fixed |
| SP5 | Undoing an MP3 track total ("3/12" back to "3") reports success but changes nothing. | `library/writer.py:203` | Fixed |
| SP6 | Undo stops on a track number that is not a number, such as "A1". | `library/writer.py:424` | Fixed |
| SP7 | One drive error stops a whole plan or undo, and the plan stays "applying" for good. Two plans on the live server are in this state (1 and 2, from 6 December, nothing applied). | `library/plans.py:607`, `library/edits.py:201` | Fixed |
| SP8 | Undoing an old tag edit replaces a newer rating with the one in the file. | `library/edits.py:118`, `library/personal.py:254` | Fixed |
| SP9 | Closing Find Tags during the lookup still applies the tags. | `features/plans/find-tags-dialog.tsx:59` | Fixed |
| SP10 | "Issue flags only" is dropped while flags load or when they fail, so Change can target every matching track. | `features/library/flags.tsx:108` | Fixed |
| SP11 | Shift-select skips rows that were never loaded, and its starting row survives a re-sort. | `features/tracks/tracks-table.tsx:171` | Fixed |
| SP12 | In plan review, Approve can write an old value while an edit is open, or an item just unticked. | `features/plans/plan-review-dialog.tsx:327` | Fixed |
| SP13 | Undo is offered after permanent deletes, and the review says the files go to the trash. | `features/plans/plan-review-dialog.tsx:59, 335`, `apply-toast.tsx:172` | Fixed |
| SP14 | Typed work is lost: a refused save on the track page, a new field not yet added, and "More operations…" in Edit Album. | `features/tags/track-page.tsx:210`, `plan-dialogs.tsx:880` | Fixed |

### Security

| # | Finding | Where | Status |
|---|---|---|---|
| SP15 | Whoever opens a new server first becomes its owner. | `auth/router.py:39` | Fixed |
| SP16 | Upload sizes are not limited before sign-in, so one huge request can use up the memory. | `subsonic/router.py:120`, `main.py:56` | Fixed |
| SP17 | Behind Docker every visitor has the same address. Ten failed logins from anyone lock everyone out for up to five minutes, and share-link limits are shared by all visitors. Confirmed in the live access log. | `auth/router.py:53`, `docker-compose.yml:32`, `share/router.py:217` | Fixed in part |
| SP18 | Publicly known default secret (the same problem as ST13). | `config.py:20` | Fixed |
| SP19 | Login attempts sent at the same moment get past the limit, and password checks hold up every other request. | `auth/router.py:54` | Fixed |
| SP20 | Resetting the password leaves Subsonic app passwords and API keys working. | `auth/service.py:91` | Fixed |
| SP21 | A hostile radio station can use up memory with an endless playlist file. | `radio/router.py:467` | Fixed |
| SP22 | A radio address can switch to a private network address between the check and the connection. This is a known shortcut in the code. | `radio/net.py:49` | Fixed |
| SP23 | A tag can close the wrapper that marks tool results as untrusted for the AI. No tool that approves or writes files was reachable. | `assistant/loop.py:47` | Fixed |
| SP24 | File paths reach the AI provider with the setting off (the same problem as ST15). | `assistant/tools.py:413` | Fixed |
| SP25 | The API description pages (`/docs`, `/redoc`, `/openapi.json`) are public. | `main.py:56` | Fixed |

### Large libraries and reliability

| # | Finding | Where | Status |
|---|---|---|---|
| SP26 | More than 32,767 vanished files at once makes every scan fail. The limit was reproduced on the test database. Other unlimited lists should be checked too. | `library/jobs.py:366` | Fixed here; other lists not checked |
| SP27 | A short drive outage while hashing marks files as done with no hash, so move and duplicate detection stop for them. | `library/jobs.py:521` | Checked |
| SP28 | A file copied, scanned, then deleted from its old place is not recognised as moved, so it loses its plays, rating and playlists. | `library/jobs.py:527` | Checked |
| SP29 | Asking for a full scan does nothing while any other scan is queued or running. | `library/jobs.py:558` | Checked |
| SP30 | A job can run twice if the worker stalls for over five minutes. | `jobs/queue.py:140` | Unproven |
| SP31 | `krill restore` skips its safety backup after any connection error. | `cli.py:104` | Checked |
| SP32 | One failed progress check ends job tracking, with no Undo button. | `features/library/api.ts:165` | Checked |
| SP33 | "Is one of" filters cannot be typed: spaces and commas vanish as you type. | `features/tracks/filter-builder.tsx:329` | Checked |

### Player and phone app

| # | Finding | Where | Status |
|---|---|---|---|
| SP34 | Changing server keeps the old server's queued ratings, downloads and play queue, and applies them to whatever has the same number on the new server. | `features/auth/api.ts:65`, `KrillPlayerPlugin.kt:172` | Fixed |
| SP35 | If a track fails to start, the old one keeps playing and its time counts towards the new one. | `features/player/player.ts:310` | Checked |
| SP36 | A long track paused for over six hours cannot be resumed in the web and Windows apps. | `features/player/engine.ts:362, 398` | Checked |
| SP37 | A play sent from the phone can count twice if the reply is lost. | `Outbox.kt:40`, `library/plays.py:50` | Checked |
| SP38 | Android, while casting: starting a track over a station stops the track. | `features/radio/radio-player.ts:53`, `cast.ts:508` | Checked in code, not on a Chromecast |
| SP39 | ReplayGain volume can stick after the app is swiped away. | `KrillPlayerPlugin.kt:647` | Unproven |
| SP40 | A half-finished download can be mixed with a different quality. | `KrillPlayerPlugin.kt:589`, `Downloads.kt:147` | Unproven |
| SP41 | A very large queue may not start, because saving it is not guarded against a full browser store. | `features/player/index.ts:74` | Unproven |
| SP42 | Previous and Next from the notification or headphones can differ from the app's own buttons. | `PlaybackService.kt:149` | Unproven |
| SP43 | Reopening the app adds a cast listener that is never removed. | `Casting.kt:71` | Checked |
| SP44 | A station started while a track is loading is stopped by that track. | `features/player/engine.ts:419` | Traced |
| SP45 | Large download lists are read again for each track on the main thread, which could freeze the app. | `KrillPlayerPlugin.kt:361`, `OfflineLibrary.kt:62` | Unproven |
| SP46 | Offline ratings are lost if a proxy answers for a server that is down. | `features/downloads/api.ts:141` | Checked |
| SP47 | Android 13 and later never ask to allow the download notification, so it is hidden. | `AndroidManifest.xml:91` | Traced |
| SP48 | On iPhones, a share link limited to one play may be used up before anything is heard. | `share/router.py:432` | Unproven |

### Smaller

- **SP49:** Smart playlists can be renamed and deleted from Subsonic apps, against `docs/subsonic.md`. Checked in code. `subsonic/router.py:685, 703`.
- **SP50:** `getOpenSubsonicExtensions` needs a sign-in. The reviewer recalled that it should be public but did not look it up. Unproven.

No requirement was found missing outright, and nothing notable was built that the spec or a decision does not cover.

## What was not covered

- No test suites, builds, browsers, phones or Chromecasts were used.
- Test files, database migrations and base interface components were read only in part. The generated API client was left out.
- Third-party packages were not checked for known vulnerabilities, and git history was not scanned for secrets. A pattern search of the current files found none.
