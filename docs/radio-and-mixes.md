# Radio and Mixes: what STATIC does and how it fits Krill

Research notes for two future library tabs, **Radio** and **Mixes**, taken from the
Android app STATIC (v1.5.1, Kotlin + Compose + Media3 + Room).
The first pass is built (PROJECT.md 6.14, decision 104); the status list below says what is in
and what is left. The rest of this page is the original research.

## Status of the first pass

Built (web app and server):
- Tables `vocab_terms`, `radio_stations`, `radio_station_genres`, `mixes`, `mix_genres`,
  `mix_tracks`, each owned by a user. Code in `server/app/radio/`.
- Radio Browser search through the server; manual stations; broadcast hours with time zone;
  ON AIR / OFF AIR; popularity tier from click counts; favourites; genre and text filters.
- The stream relay: signed URL, .pls/.m3u follow, ICY strip, now-playing title; SSRF guard on
  every hop (`RADIO_ALLOW_PRIVATE` to allow LAN streams).
- Mixes with oEmbed "Fetch details" (SoundCloud, Mixcloud, YouTube) and a tracklist; they open
  on their own site (links only, no embeds).
- One genre, mood and style list shared by stations and mixes, managed in Settings; the music
  library's genres are merged into the genre list and suggested in the tag editors.
- Map view (Leaflet, OpenStreetMap tiles) and latitude/longitude fields with a map to pick them.
- Import of a STATIC backup zip (Settings → Import from STATIC, `app/radio/static_import.py`).
  A re-import updates stations (matched by stream URL or Radio Browser UUID) and mixes (by URL).
  Station images in the zip are stored by Krill (`app/radio/images.py`, served by
  `GET /api/radio/stations/{id}/image`). Dropped: the popularity tier emoji (recomputed from the
  click count), a mix's separate mix title when it has a full title, and its streaming-site name
  (detected from the URL).
- Mixes has two views, Saved and Feed, both in the Albums cover grid (decision 135). Feed shows
  the uploads of followed SoundCloud accounts through the official API with the user's own app
  (Settings → Apps and Services → SoundCloud; code in `app/radio/soundcloud.py`, refreshed by the
  `soundcloud_feed` job). An upload can be saved as a mix. Not yet: Mixcloud and YouTube feeds,
  SoundCloud reposts and playlists, on.soundcloud.com short links.

Left for later:
- Uploading or removing a stored station image from the station dialog.
- Manual ordering, Random Station, skipping OFF AIR stations on next/previous.
- AutoGain levelling, HLS streams, a per-user cap on relay connections, DNS pinning.
- Android: Radio in the browse tree and background playback; Windows app check.
- Assistant tools for stations (search, play, propose; never write).

## What STATIC is

A side-loaded Android internet radio player for a **hand-curated** station list (no built-in
directory browsing, no accounts, everything on the device), plus **Saved Mixes**: bookmarks for
DJ sets on SoundCloud, Mixcloud and YouTube. The design goal is a snappy, personal alternative to
Transistor.

## Feature inventory

### Stations (Radio)
- **Adding:** paste a stream URL, or search [Radio Browser](https://www.radio-browser.info)
  (`GET /json/stations/search` by `name` or by `tag`, 30 results, searches run 400 ms after typing
  stops).
- **Source/override fields:** name, image, country, coordinates, bitrate, description and
  language each keep the Radio Browser (or ICY) value and an optional user override. The shown
  value is `override ?? source`. Stream URL, website and favourite are plain user fields.
- **User vocabularies:** genre (several per station), mood (one) and style (one). Each comes from
  a vocabulary the user manages in Settings, with seeded defaults. Genre deliberately never comes
  from Radio Browser tags or ICY `icy-genre`, because those were too messy.
- **Popularity tier:** the Radio Browser click count is captured once, when the station is added.
  Stations are then ranked into five emoji tiers by percentile (❄️ 🧊 😐 🔥 🌋), and the ranking
  is recomputed only when a station is added or removed.
- **Live hours:** each station can have `HH:mm` from/to times in the station's own country time
  zone, or be marked 24/7. They are converted to the listener's chosen IANA zone, and windows can
  wrap past midnight. Stations outside their hours show OFFLINE and are skipped by
  Next/Previous/Shuffle.
- **Views:** list, grid and a world map (osmdroid with OpenStreetMap tiles; the map also picks a
  station's coordinates). Filters: favourites, genre, country, mood and style, plus name search.
  The order is manual (favourites pinned on top, then up/down reordering).
- **Cards:** "ID plate" cards carry bubbles at fixed corners: favourite at top left, popularity
  and mood at top right, and genres along the bottom (list view only).

### Playback
- Media3 ExoPlayer in a `MediaLibraryService`:
  - An Android Auto browse tree with a "Random Station" entry.
  - Previous/next station mapped to the native skip commands, plus a custom shuffle button.
  - A sleep timer.
- **ICY metadata:** `StreamTitle` updates the now-playing line live, and `icy-br` gives the
  bitrate (display only).
- **Auto-gain:** a software AGC audio processor, because radio streams carry no loudness tags.
  It tracks short-term RMS and adapts slowly toward a target level. Toggled by "Normalize volume".
- **Stream buffer:** configurable from 5 to 120 s; only the buffer depth changes.
- **Network:** an OkHttp data source with a browser-like User-Agent and cross-protocol redirects.
  Cleartext HTTP is allowed, because many streams are HTTP-only. HLS is supported.
- **Chromecast** (opt-in) has a burst-buffer proxy. The roughly 15 s cast stall comes from
  Icecast's burst-on-connect size, not from the codec.

### Saved Mixes
- Fields:
  - URL, with the source detected from it: SoundCloud, Mixcloud, YouTube or other.
  - Full title, artist, mix title and the radio show it came from.
  - Genre(s), mood and style from the same vocabularies as stations.
  - Image, release date (`DD/MM/YYYY`), favourite, description and date added.
  - A tracklist of rows with artist, title and an optional timestamp.
- **Metadata:** fetched from each provider's official oEmbed endpoint (title, artist, artwork).
  Mixcloud returns `image` instead of `thumbnail_url`.
- **Playback:** tapping a mix opens it in the provider's own app or site. STATIC never plays mixes
  itself. A mix can also be shared into the app from SoundCloud or Mixcloud.

### Backup
- One zip holds stations, mixes, tracklists, the vocabularies and uploaded images (as
  `stations.json`, `mixes.json` and `images/<id>.jpg`).
- Transistor `collection.json` zips can be imported one way.

## How it maps onto Krill

| STATIC | Krill |
|---|---|
| Room DB on the phone | Postgres tables (`radio_stations`, `station_tags`, `mixes`, `mix_tracks`, tag vocabularies), each with `user_id`. Alembic migration |
| Radio Browser calls from the app | Server-side search endpoint (`/api/radio/search`), so clients never call third parties directly and the User-Agent is set in one place |
| ExoPlayer plays the stream URL | Web: the stream is relayed by the server (`/api/radio/{id}/stream`). Reasons: browsers cannot read ICY metadata, HTTP streams are blocked on an HTTPS page (mixed content), and the Web Audio graph (equalizer, M14) needs same-origin or CORS audio. Android and Windows can use the same relay, or the stream directly |
| ICY `StreamTitle` | The relay strips ICY metadata and publishes now-playing (SSE or polling) |
| AutoGain processor | Web: a Web Audio compressor/AGC node beside the equalizer. Android: an audio processor next to Krill's `EqFilter` |
| Media3 browse tree | Krill's `PlaybackService` browse tree gains a Radio node (and Random Station) |
| Live hours, time zone setting | Same rules. The time zone becomes a user setting; the country-to-zone table is reused |
| Map (osmdroid) | Leaflet with OpenStreetMap tiles. CSP `img-src` needs the tile host |
| oEmbed for mixes | Server-side fetch on save. Artwork cached through the existing cover/art path |
| Open mix externally | Link out, or embed the provider's player (SoundCloud, Mixcloud and YouTube iframes; CSP `frame-src` must allow those hosts). Krill should not stream or download the audio |
| Backup zip | Import STATIC's own zip into Krill (the same kind of job as the MusicBee import), so the existing collection carries over |

### Points to settle before a spec
1. **Server fetching user-supplied URLs.** The stream relay and the oEmbed fetch should:
   - allow only `http` and `https`;
   - refuse private and loopback addresses unless the user allows them (SSRF);
   - cap connections per user, and time out idle relays.
2. **Relay cost.** Every web listener costs one upstream connection, and the relay is long-lived.
   It needs its own lane, so it cannot take the API's worker slots.
3. **Player interface.** A live stream has no duration or seek. Next/previous means next/previous
   station, and skipping OFFLINE stations follows STATIC's rule. The queue, scrobbling and play
   counts must not treat a station as a track (PROJECT.md 6.3 personal metadata).
4. **Transcoding badge.** The relay passes bytes through unchanged, so a stream never shows
   "Transcoded" (rule 8).
5. **AI assistant.** It could search and play stations or propose new ones. It must never write
   (rule 11).
6. **Mixes.** Decide on embedded players versus links only. Embeds bring third-party cookies and
   CSP changes.
7. **Tabs.** Radio and Mixes join Albums, Artists, Tracks and Playlists. Phones need a home for
   them too (the bottom navigation or the library tabs).
8. **Out of scope for a first cut:** Chromecast, the burst-buffer proxy, Transistor import.
   (Chromecast came later without the burst-buffer proxy: stations cast through the relay as
   live streams, PROJECT.md decision 141.)
