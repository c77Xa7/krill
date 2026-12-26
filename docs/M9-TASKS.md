# Krill M9: Transcoding — Task List

Goal: optional transcoding, off by default, and always visible when it happens. Read PROJECT.md 6.11.

Prerequisites: M8 complete.

## T9.1 Settings and policies
- Server switch (off by default); per-client policy: Never, On mobile data only (Android), Always; format (Opus default, AAC, MP3) and bitrate presets.
- Never transcode lossy files already at or below the target.

**Acceptance:** Policy resolution unit-tested for every combination.

## T9.2 Pipeline and cache
- ffmpeg whole-file transcodes in the worker; cache volume with size limit and least-recently-used eviction; one transcode per CPU core at most.
- Seeking works on transcoded files; gapless still works.

**Acceptance:** Cache limits enforced; concurrent requests for the same file share one transcode.

## T9.3 Visibility
- Every stream and download response says whether it is original or transcoded (format and bitrate).
- Badges: now playing ("Transcoded · FLAC → Opus 160 kbps"), queue icons, download labels, Android Auto subtitle field, server dashboard of active transcodes.

**Acceptance:** Playwright tests confirm badges appear exactly when transcoding.

## T9.4 Subsonic
- Honour `maxBitRate` and `format` when transcoding is enabled.

**Acceptance:** Subsonic tests cover both enabled and disabled.

## Out of scope
Android offline downloads (M11).
