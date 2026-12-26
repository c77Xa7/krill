# Krill M8: Subsonic-Compatible API — Task List

Goal: existing apps such as Symfonium can browse and play the Krill library.

Prerequisites: M7 complete.

## T8.1 App passwords and API keys
- Per-device app passwords for Subsonic clients, separate from the login password, revocable.
- Stored encrypted (Subsonic token auth needs the server to compute `md5(password + salt)`), never hashed-only.
- OpenSubsonic API key extension supported.

**Acceptance:** Token, password and API key auth all work; revoked credentials fail.

## T8.2 Endpoints
- At least: `ping`, `getLicense`, `getOpenSubsonicExtensions`, `getMusicFolders`, `getIndexes`, `getArtists`, `getArtist`, `getAlbum`, `getSong`, `getAlbumList2`, `getRandomSongs`, `search3`, `getPlaylists`, `getPlaylist`, `createPlaylist`, `updatePlaylist`, `deletePlaylist`, `stream`, `download`, `getCoverArt`, `star`, `unstar`, `getStarred2`, `setRating`, `scrobble`, `getLyricsBySongId`.
- XML and JSON response formats.
- Ratings, stars and scrobbles go through the personal metadata service.
- `maxBitRate` and `format` ignored until M9 (original file sent).

**Acceptance:** Response tests for every endpoint in both formats.

## Owner checkpoint
- Connect Symfonium (or another Subsonic app) on Android over Tailscale HTTPS and report anything that does not work.

## Out of scope
Transcoding.
