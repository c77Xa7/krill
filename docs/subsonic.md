# Connecting a Subsonic app

Krill speaks the Subsonic API (with OpenSubsonic extensions), so apps such as Symfonium, DSub,
Substreamer or Feishin can browse and play your library.

## 1. Make a credential for the app

Open **Settings → Subsonic apps** in the Krill web app.

1. Type a name for the device or app, for example "Phone, Symfonium".
2. Choose **App password** (works with every Subsonic app) or **API key** (only apps that support
   the OpenSubsonic API key extension).
3. Select **Create**. Krill shows the server address, your username and the new password or key.
   Copy them now: the password or key is shown only once.

Your Krill login password does not work in Subsonic apps. Give each device its own app password,
so you can revoke one (the bin button next to it) without signing out the others. A revoked
credential stops working at once.

## 2. Enter it in the app

| App asks for | Enter |
|---|---|
| Server address / URL | The address shown in Krill, for example `https://krill.your-tailnet.ts.net`. Do not add `/rest`; the app adds it. |
| Username | Your Krill username (not needed with an API key) |
| Password | The app password |
| API key | The API key, if the app supports OpenSubsonic API keys |

If the app has a "legacy" or "plain password" authentication option, leave it off; Krill
supports both the token method and plain passwords.

## 3. Use HTTPS

Use HTTPS whenever the app connects from outside your home network, for example through
Tailscale Serve. Over plain HTTP the password (or the token made from it) and your music travel
unencrypted.

## What works and what does not (yet)

- Browsing by artist, album, genre and folder, search, random songs, album lists, cover art,
  lyrics, streaming and downloads.
- Playlists: create, rename, add and remove songs, delete. Smart playlists play but cannot be
  changed from a Subsonic app.
- Starring a song marks it as loved in Krill. Album and artist stars are kept by Krill only.
- Ratings (1 to 5 stars) and played songs (scrobbles) are stored the same way as in the Krill
  app, following your storage settings for ratings and play statistics.
- Streaming follows the app's bitrate limit and format (Opus, AAC or MP3) when transcoding is
  switched on in Krill's Settings, under Transcoding; otherwise, and for downloads, the original
  file is sent. Lossy files already at or below the limit are always sent as they are. See
  [transcoding.md](transcoding.md).
- Artist biographies, similar songs, podcasts, internet radio, bookmarks and shares return
  empty lists.
