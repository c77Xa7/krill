# Krill: Handoff to Claude Code

How to use this pack to build Krill with Claude Code, one milestone at a time.

## 1. What's in the pack

| File | Purpose |
|---|---|
| `HANDOFF.md` | This guide: setup, prompts, milestone order, owner checkpoints |
| `CLAUDE.md` | Rules and conventions Claude Code reads automatically in every session |
| `PROJECT.md` | Full specification and decisions |
| `LICENSE` | AGPL-3.0 licence |
| `docs/DESIGN.md` | Visual design: modes, accents, layouts, component mapping |
| `docs/M0-TASKS.md` … `docs/M14-TASKS.md` | One task list per milestone, with acceptance criteria and owner checkpoints (M10 and M11 are with the Android app) |

## 2. Setup

1. Create an empty folder for the project on the server, for example `D:\Dev\krill`.
2. Copy the whole pack into it, keeping the folder structure (`CLAUDE.md`, `PROJECT.md`, `HANDOFF.md`, `LICENSE` in the root; the rest in `docs/`).
3. Open Claude Code in that folder.
4. Start with the M0 prompt below. Claude Code will create the private repo `c77Xa7/krill` and push the scaffold as part of M0.

Tip: start a fresh Claude Code session for each milestone so it begins with a clean context; `CLAUDE.md` gives it the rules every time.

## 3. Prompts

### First session (M0)
```
Read CLAUDE.md, PROJECT.md, docs/DESIGN.md and docs/M0-TASKS.md.
We are building Krill. Start milestone M0.
Create the private GitHub repo c77Xa7/krill and push the scaffold as part of T0.1.
Work through the tasks in order. After each task, run the tests, lint and type checks,
commit, then stop and summarise what you did and how to check it before moving on.
Ask me before anything that touches file writes, file moves, auth or the data model
if the docs don't already settle it.
```

### Every later milestone (replace N)
```
Read CLAUDE.md, PROJECT.md, docs/DESIGN.md and docs/MN-TASKS.md.
Start milestone MN on a new branch. Work through the tasks in order. After each task,
run the tests, lint and type checks, commit, then stop and summarise what you did and
how to check it. Stop at every owner checkpoint in the task list and tell me exactly
what you need from me. When all tasks pass their acceptance criteria, open a pull
request with a summary and update PROJECT.md if any decision changed.
```

### If a session runs long
```
Summarise where we are in milestone MN: tasks done, task in progress, anything blocked.
```

## 4. Milestone order and owner checkpoints

| Milestone | What you get | Your checkpoints |
|---|---|---|
| **M0** Skeleton | Krill runs in Docker, setup and login, CI | Confirm `docker compose up` works on the server |
| **M1** Scan | Library indexed and browsable; **no file writes** | Mount your music **read-only** and run a first real scan; report track count, time, errors |
| **M2** Tags | Tag and rating editing with safe writes and undo | **Back up your library first.** Run the tag inspector on MusicBee-rated files; confirm storage defaults; test on a copy of a few albums and check them in MusicBee |
| **M3** Library UI | Full styled library, filters, sorting | **Approve the style guide page** before the screens are built |
| **M4** Batch and organise | Batch edits, organiser, cover art, MusicBrainz, health reports | Try a batch edit and an organise on test albums |
| **M5** Playlists and MusicBee import | Playlists, M3U, MusicBee data import | **Export MusicBee's iTunes XML** and run the import dry-run |
| **M6** Playback | Browser player, gapless, ReplayGain, lyrics, scrobbling | Listen; check gapless albums |
| **M7** AI assistant | OpenRouter assistant with approval-only changes | Add your OpenRouter key; try a few requests and proposals |
| **M8** Subsonic | Symfonium and similar apps work | Connect Symfonium over Tailscale |
| **M9** Transcoding | Optional transcoding, clearly labelled | Try it on mobile data |
| **M10** Android spike | Minimal app playing in Android Auto | **Go / no-go:** install the APK, enable Android Auto developer settings and Unknown sources, test in the car |
| **M11** Android app | Full app, offline downloads, Android Auto | Approve the app on your phone; **store the signing key safely** |
| **M12** Windows app | Desktop app with media keys and installer | Install and use it |
| **M13** Hardening | Backups, docs, security, releases | Do the restore drill; restart the server and check Krill comes back on its own |
| **M14** Equalizer | 10-band EQ on web, Windows and Android | Approve the look and sound |

## 5. Things to keep in mind

- **Your music is only touched from M2 onwards.** Keep the music mount read-only (`:ro`) until you are ready for M2, and keep a backup.
- **Claude Code never uses your real library for tests.** It uses the generated test library. Real-library checks are yours, at the checkpoints.
- **Review each pull request** before merging, especially M2 (safe writer), M4 (organiser) and M7 (AI approvals).
- **If something in the docs is wrong or changes**, tell Claude Code to update `PROJECT.md` (and `CLAUDE.md` if a rule changes) so later sessions follow the new decision.
- **Still open** (settled at the checkpoints): exact rating tag conventions (M2), default storage modes (M2), final screen look (M3).
