# Transcoding

Krill can send smaller files to devices on slow connections. It is **off by default**: every
device gets the original file until you switch it on. Whenever audio is transcoded, Krill says
so: the player shows "Transcoded · FLAC → Opus 160 kbps" instead of "Original · FLAC 16/44.1".

## Switch it on

1. Open **Settings → Transcoding**.
2. Tick **Allow transcoding on this server** and pick the default format (Opus, AAC or MP3),
   bitrate and cache size. Save.
3. On each device, choose when that device wants transcoded audio: **Never** (the default),
   **On mobile data only** (Android; browsers that cannot tell get the original), or
   **Always**. A device can also pick its own format and bitrate.

Lossless files (FLAC, WAV, ALAC and so on) are transcoded when a device asks. Lossy files
(MP3, AAC, Opus, Vorbis) are only transcoded when they are above the target bitrate; a
128 kbps MP3 is never re-encoded to 160 kbps.

Opus is the best choice: it sounds best at low bitrates and keeps gapless albums gapless. AAC
and MP3 work everywhere but may leave a tiny gap between tracks on some players.

## What you see

- **Player bar and Now playing:** a badge with Original or Transcoded, the format and bitrate.
- **Queue:** a small arrows icon on tracks that will be transcoded.
- **Download** (Now playing): asks for the original or a transcoded copy, both labelled.
- **Settings → Transcoding:** transcodes in progress and how full the cache is.

## Subsonic apps

When transcoding is on, Subsonic apps get the bitrate limit and format they ask for (see
[subsonic.md](subsonic.md)). Downloads from Subsonic apps are always the original file.

## Load and disk space

Transcodes run in the worker, at most one per CPU core, and each file is transcoded once and
kept in a cache under the app data volume (`/data/transcode`). When the cache passes its size
limit, the files used longest ago are removed. Your music files are only read, never changed.

On Windows hosts, consider excluding the app data volume's `transcode` folder from Microsoft
Defender real-time scanning: each transcode writes a new file there.

## Converting files

Transcoding never changes your music files. Converting does: **Convert** on a selection, and
**Settings → File management → Converting new files**, which converts new files as a scan finds
them and has **Convert library…** to convert every file you already have. Each conversion is a
change plan: logged, and undone from Changes.

**Never convert up in bitrate** is on by default, for new files and for Convert library. A lossy
file below the chosen bitrate keeps its own, rounded down to the format's next step: a 160 kbps
AAC file becomes a 160 kbps MP3, not a 320 kbps one. A lossless file is converted at the chosen
quality. A file that could only go up (a lossy file into FLAC or Apple Lossless, or one whose
bitrate is unknown) is left as it is, and so is a file already in the chosen format.
