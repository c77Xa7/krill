# Changelog

All notable changes to Krill. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and Krill uses [semantic versioning](https://semver.org/): one version for the server, the web app and
the Android, Windows and Linux apps. How to cut a release: [docs/releasing.md](docs/releasing.md).

## [Unreleased]

## [0.10.1] - 2027-01-02

### Added
- Choose the view Radio opens in, List, Grid or Map, in Settings → Appearance → Library Tabs. Until you do, it is the one
  you used last.

## [0.10.0] - 2027-01-02

### Added
- Radio has a third view, Grid, beside the List (still the default) and the Map: large logos, as in Albums.
- Choose what stations show, in the list and in the grid separately: on air, off air, genres, popularity, country, codec,
  bitrate and more, as text or as a pill, with its colour, size and, in the grid, its corner. It is in View options.
- A station's picture can come from a file, the clipboard or an image search (Radio Browser and Wikidata): Edit image in
  its menu, which a right-click or touch and hold on the station opens too.

### Fixed
- Android: radio no longer stops when the phone locks. It now plays in the same player as your music, so it also has
  the notification and the lock screen buttons.
- The Lively style no longer draws a line under the view switch on phones.
- A station's logo that could not be loaded kept its place after the station got a new address for it.

## [0.9.0] - 2027-01-01

### Added
- A sleep timer, the moon in the player: music pauses after 15 to 90 minutes or when the track ends, and radio stops
  after the time you choose. On Android it also works with the screen off.
- Play History, in the menu (☰): every play, newest first, and your top tracks, albums and artists of the last 7 days,
  30 days, year or all time.
- Smart playlists can be in random order, which is new every day. With a limit, that is a daily pick from your library.
- Auto-DJ: music goes on when the queue runs out, with tracks that go with what you played. Turn it on in the queue or in
  Settings → Playback. Play similar, in the menu of a track, album or artist, starts from that one, and Auto-DJ in the
  menu (☰) plays a genre, a decade or anything from your library.
- Volume levelling for tracks without ReplayGain tags: Settings → Library → Scanning → Measure loudness works it out in
  the background, without changing your files. Off until you turn it on.
- Crossfade, in Settings → Playback: one track runs into the next over 2 to 12 seconds. Albums still play without gaps.
- Lyrics from LRCLIB for tracks without their own, and a biography and similar artists on the artist page (Wikipedia and Deezer). Both are off until you turn them on in Settings → Library → Lyrics and Artists.
- Virtual tags: columns made from a track's other tags, such as "{genre} {decade}s", in the Tracks tab's Columns menu. They sort, and filter tracks and smart playlists, like any other column.
- Android: Keep played music, in Downloads. Tracks you play stay on the phone, up to a size you choose, and play without a network.
- Android: Bit-perfect USB, in Settings, Playback. On Android 14 and newer, music goes to a USB DAC unchanged, at each track's own sample rate, if the phone supports it. Off by default.
- Windows app: Exclusive output (WASAPI), in Settings, Playback. Music goes straight to the sound device of your choice,
  past Windows' mixer, at each track's own sample rate. Off by default.
- Rank the albums of a playlist: Move and rank albums… in its menu numbers them, and moves them up and down. The number
  is on each cover and in what you share.
- Share, in a playlist's menu, takes the place of Copy: the album list, the track list, and a chart image, with the
  covers five to a row and the names, labels and genres beside them. Copy it or save it as a PNG.

### Changed
- Every section in Settings is folded behind its heading, as Genres, Moods and Styles was. Press one to open it. A
  section that is alone in its dialog is open from the start.
- Every genre box (tags, stations, mixes) suggests from the genre list you chose, your own or MusicBrainz's, and from
  nothing else. It opens on a click, and finds what you type anywhere in a name. Before, it only knew genres already in
  use, so a new library had no suggestions.
- Settings → Library → Genres, Moods and Styles shows all of MusicBrainz's genres when that is your list, and has a
  search.
- MusicBrainz's genres have a capital on each word ("Deep House", "UK Garage"). A genre already on your tracks keeps the
  spelling it has there.
- On phones the current tab is a filled circle. There and in every tab bar and switch, the highlight stretches to what
  you choose and bounces as it lands.
- Dark grey takes the place of black as an accent, in Lively and for light mode in Classic, and every shadow is black
  again. Where you had picked black, you now see dark grey.

### Fixed
- Minimising Now Playing on a phone no longer shows that view's colour in the player bar for a moment.
- On phones, Play and Shuffle stay on one row beside a playlist's picture, also while it plays.
- Android: Export M3U saves its file in the phone's Downloads folder; before, nothing happened.

## [0.8.1] - 2026-12-31

### Fixed
- A cover whose request got lost on the way is asked for again, instead of staying blank until you leave the page.
- Music no longer stops after a track because the request for the next one got lost: it is asked for again, and the
  tracks already known are handed to the phone at once.

### Changed
- On phones the now playing bar and the tabs under it are taller, so the play button's shadow no longer touches the edge.
- With a black accent the shadows of black buttons and of a black now playing bar are dark grey, so they can be seen.

## [0.8.0] - 2026-12-31

### Added
- Choose the genre list Issue Flags goes by, in Settings → Library → Genres, Moods and Styles: your own, or
  MusicBrainz's with its 2,200 genres. Genres you use that are not in the list are marked, so you can rename them
  there. Your own list is kept when you switch.

### Changed
- Lively's accent can be changed: it is black until you pick another in Settings → Appearance, for dark and for light
  mode. Pressing Lively again changes the blocks of colour and keeps your accent. Classic keeps its own accents.
- In Lively only the play button of the player has a background, the accent. The other buttons are plain icons, with a
  dot under one that is switched on.
- In Lively menus, popovers and the lists of drop-down fields are coloured too.
- The menus of albums, tracks, artists and labels are sorted into groups with a line between them: playlist and rating;
  Go to, More info and Search; tags, image and files; Share, Copy and Download; and Delete by itself. Show in folder
  has moved to Go to, and Edit tags lists the editors first and the clean-ups under a line.

### Fixed
- A menu item whose side menu is open is readable with every accent.

## [0.7.3] - 2026-12-28

### Added
- **Delete my profile** in Settings, under Profiles and Sign-In: anyone can delete their own profile with its playlists, ratings and history. An owner chooses who takes over; the last one leaves the library and settings for the next owner, who needs the setup code. Music files are never touched.

## [0.7.2] - 2026-12-28

### Fixed
- The Android app asks to show notifications when you download, so newer phones show the progress.
- A rating given on the phone while the server is down is kept and sent later, also when a service such as Cloudflare answers in the server's place.
- When a track can't start, the one before it stops, and its time no longer counts towards the new track.
- A station you start while a track is still loading is no longer stopped by that track.
- A file copied to a new place, scanned, and only then deleted from the old one keeps its plays, rating and playlists.

## [0.7.1] - 2026-12-28

### Changed
- The Android app no longer has the Donate on Ko-fi button, as Google Play limits links to payments outside it.

### Fixed
- A colour or style picked right after Krill opens is kept. On a slow connection the server's saved one replaced it.

## [0.7.0] - 2026-12-27

### Added
- Merge several albums into one: select them on the Albums page and choose Merge. The dialog shows which tags differ
  between them, marks the ones that keep them apart, and gives every track the values you choose.

### Changed
- In Lively all buttons in the menu and all cards in Settings have the same colour, and track rows are Classic's light
  grey.

## [0.6.1] - 2026-12-27

### Changed
- In Lively the menu's buttons and its light and dark switch are coloured.
- Track rows on phones stay white when Lively colours the main panel, so they are easier to read.

## [0.6.0] - 2026-12-27

### Added
- Lively can colour the main panel behind your albums, tracks and labels too: tick it under the style in Settings →
  Appearance.
- In Lively the tabs at the bottom of the phone have a colour of their own.

### Changed
- Every press on Lively now changes every colour. The space around the panels stays plain light or dark.

### Fixed
- Lively's header often stayed the same blue. It has a colour of its own now.
- On a slow connection, a setting or favourite changed right after opening a page could flip back.
- Looking something up on MusicBrainz tries again when MusicBrainz does not answer, instead of failing at once.

## [0.5.0] - 2026-12-27

### Added
- Krill looks for an update when it opens and tells you when there is one: the Windows and Linux apps ask your server
  and GitHub, the Android app asks Google Play. Turn it off in Settings → Version History.

### Changed
- Lively gets new colours every time you press it. Classic keeps the accents you chose.
- The Android app shows running jobs as a bubble, unless you chose messages.
- Version History in Settings is a small button beside Feature Requests and Donate on Ko-fi.
- Every tool that builds Krill's apps is locked to an exact version.

### Fixed
- A message on screen no longer covers the licence line at the end of Settings.
- Changing a setting several times quickly could save an older choice.

## [0.4.0] - 2026-12-27

### Added
- Check for updates in Settings → Version History, in the Windows and Linux apps, with or without a server. On Android
  it opens Krill on Google Play.

## [0.3.0] - 2026-12-27

### Added
- Settings has a link to Krill's privacy policy, which is also on krillfm.cc.
- Coming from the STATIC radio app? Import from STATIC in Settings now also works in the apps without a server.

### Changed
- Find tags: picking a release now also writes its record label, catalogue number, barcode, original
  release date, media format and ISRCs, and genres for tracks that have none. It finds a cover more often: an edition without
  a picture of its own takes the one MusicBrainz shows for the album. Krill says so when there is none.
- Radio and Mixes: the forms for adding and editing use the same text boxes, lists and headings as the tag editors.
  Several genres go in one box, parted by ";". The map's buttons have Krill's look, and what you type has one weight
  in every form.
- Radio: on the map, each station is its logo in a circle.
- Settings: Feature Requests is a button above Donate on Ko-fi, the same size.
- Android: the app no longer links to its own download on your server.

### Removed
- Tags from Bandcamp links: Bandcamp refuses to be read by other programs. Search Bandcamp stays in every item's menu.

## [0.2.0] - 2026-12-26

### Added
- No server? The Android, Windows and Linux apps now also work without one, for radio, mixes and new releases. They
  stay on the device, and when you connect a server later Krill offers to copy them to your profile.
- Settings → Feature Requests: tell the maker of Krill what you would like it to do.
- Android TV and Google TV: the Android app installs there too, and works with the remote (first version).
- Android Auto: picking a mix opens it in SoundCloud, Mixcloud or YouTube Music on the phone, and says so when that
  app cannot play in the car. Turn it on in Settings → Playback and Streaming → Android Auto.
- Share links: a reminder to share only music you may share.
- Double-clicking a track on an album's page plays it, as in Tracks.
- Krill for Linux: the same app as on Windows, as a .deb for Ubuntu, Debian and Mint and an AppImage for the rest.
- Settings → Appearance → Style: Lively, the look of Krill's website, with thick outlines, big shadows and blocks of
  colour: the header in your accent, the details panel mint, the player orange and every round button yellow. Classic
  is still the default.
- Settings → Appearance: the background can also show dots, lines, diagonals or diamonds instead of squares.
- Settings → Version History shows what changed in each version, and Donate on Ko-fi is there if you want to help.
- Opening your profile from the menu grows out of its button, like the rest of the app.
- Profiles (Settings → Profiles and Sign-In): the owner can add others, each with their own playlists, ratings,
  history and look over the same library. Each is Read only, Read and edit, or Read, edit and delete; the server's
  settings stay yours. You can change your own username.
- Settings → Library → Pictures: Find album artwork looks for a cover for every album without one, for you to review.
- Sign in with a password, a 4-digit PIN or, for the owner to choose, without signing in at all (with a warning:
  anyone who can reach the server gets in). Biometrics can take the place of the password or PIN on each device.
- Health: Fix all for mixed years, mixed genres, compilation marks, missing track numbers and missing tags, with a
  choice of how. You see what would change first, and all of it can be undone.
- Health → Missing Tags: pick the tags to check there, with how many tracks lack each, and fill in several at once
  from MusicBrainz (label, album artist, genre, catalogue number and more). Fix by hand edits all the tracks at
  once, or lists them with a box for each.
- Setup Krill.cmd sets Krill up with Docker on Windows: it asks for the music and backup folders and does the rest.
- Settings → File Management → Removing Tags: tick tags you don't want and take them out of every file in one go,
  with undo.
- Health: Delete duplicates, keeping the copy at the bitrate you want (and going higher or lower when there is
  none), or the higher or the lower quality one.
- Health and issue ticks: missing tracks, from gaps in the track numbers (which cannot see tracks after the last
  one you have) and from the album's release on MusicBrainz.
- Assistant: add pictures to a message or paste them in, for models that take pictures. Krill warns when the chosen
  model does not. Chats can be renamed and pinned.
- Phones: swipe the paused mini player away to stop and clear the queue.
- A button to empty a tag's text field, next to its copy button. On phones the page darkens behind the field.
- Stars pop when you rate.
- Android: share a mix from SoundCloud, Mixcloud, YouTube or a browser to Krill. Add a Mix opens with its title,
  DJ and cover filled in, for you to change before saving.
- Android Auto: a Playlists tab, with your playlist folders. Mixes moved into Radio, as Android Auto shows four
  tabs at most.
- Shuffle stations: a button in the player bar while a station plays, and on Android Auto's playing screen.
- Windows app: cast to a Chromecast, as in Chrome: tracks and radio stations, from the same cast button.
- Windows app: zoom with Ctrl and +, - or 0, as in a browser.
- Windows app: a server behind a Cloudflare Access login. Krill opens the login in your browser and goes on
  by itself; when the login ends, a bar offers it again. See docs/windows.md.
- The menu (top right) has Rescan Library: looks for new and changed music now, and says what it found.
- Playlists: folders, a cover made from the first four albums (or a picture you upload), and the same menu on
  a right-click on its cover as on its page, with Export M3U and Copy (a list of its albums or its tracks).
- Playlists: remove an album or a track from its menu, and move whole albums: drag the covers with a mouse, or
  use the arrows in Move albums… (phones).
- Add to playlist lists the playlist you edited last first, has a search, and asks before adding a track that is
  already in the playlist.
- Edit album has Compilation (Yes or No).
- Add to playlist in the menu of every album, artist, label and track, and of a selection: pick a playlist or
  make a new one there. An artist's tracks on other artists' albums come along.
- Batch edit can set or clear Compilation, for albums marked as one on only some tracks.
- A playlist opens as the albums its tracks are on; a switch shows the tracks and their order.
- Wide screens: every track row starts with its album artwork, and each row is a card, as on phones.
- Phones: Tracks' table can show the album artwork (Columns, Artwork), always as the first column.
- A track's menu has More info: its tags, file, listening and identifiers on one page, with a spectrogram
  below. Its scale names the frequency each quality usually reaches (FLAC, 320 kbps, 192 kbps and so on).
- Settings → Appearance → Notifications: a job that changes files can show as a small bubble that counts
  down the items left and turns green when done, instead of a message. Tap it for the message. On phones it
  sits at the top left and opens along the top.
- Cancel in the message of a running job. What was already done stays, and can be undone.
- Phones: a tile you tap (album, artist, label and so on) gives a quick press.
- History marks a deletion that can no longer be undone as Deleted for good.
- A logo: a k made of cable with a neon yellow jack plug, in the page header, the sign-in screen, the browser
  tab, the Windows app icon and the Android launcher, start-up screen and
  playback notification. It also follows Android 13's themed icons. In the app the plug takes your accent.
- Edit tags → Split artist from title…: for compilations whose titles read "Artist - Title". You give
  the separator and whether the artist comes first; the artist part goes to Artist, the rest stays the
  title, and the album artist does not change. A batch edit, so you review it, and it is undoable.
- Settings → Issue Flags: rules that mark problem albums (a genre not in your list, tracks from
  different years or genres, a compilation flag on only some tracks, the album artist spelt differently,
  no cover art, a track without a number, or without tags you pick), and rules you write yourself from
  any field or tag. The assistant can propose one for you to approve. An album's page names every rule it
  breaks, and Grid options → Issue icon shows a warning icon on those covers.
- Filters → Issue flags only, in Albums, Artists and Tracks. Tick particular issues, such as No album
  artist, to see just those.
- Albums: Select all in the selection bar takes everything the filters match, for one batch edit.
- Edit tags → Artist as album artist…: copies each track's artist to its album artist.
- A copy symbol at the end of each text box when editing tags.
- Rate… in the menu of an album or a track. An album's stars are its own, kept in Krill and not in your
  files. Filters have Track rating and Album rating, in stars.
- A track's menu has Go to: its artist, its album and its label.
- Android app: notes in the server's log on why playback stopped and how long the app took to come back.
- The server keeps its request log (`access.log`) when it is updated.
- Phones: pull an album's cover down to close the album.
- Phones: a field you type in moves into a slim bar on top of the keyboard, with its name, Done and a row of
  suggestions to tap, so the keyboard never covers it. The page behind is not dimmed: tap another field to
  go on with that one.
- Android app: a half circle at the right edge while a long list scrolls: hold and drag it to go through the list quickly.
- Favourite labels: a star on their picture, a button to show only them, and a sort that puts them first.
- Every item menu has a Search group: Google, Google Images, Bandcamp, Discogs, RYM and Spotify.
- Remove track number from title can take a # before the number too ("#1 The Song"). Off by default.
- A colour picker of Krill's own, for the accents and pill colours: the colour in a circle, opening
  presets, sliders and the hex value.
- Phones: Tracks has two views, a list (title over artist and album, the default) and the table, which
  scrolls sideways and has a Columns button to show, hide and reorder its columns.
- Phones: an album by Various Artists (or VA) shows each track's artist.
- Settings → Genres: Rebuild from library… clears the genres nothing uses and adds every genre on your
  tracks, after showing what it will change.
- Settings → Appearance: a background grid in the accent, with square size, line width and
  opacity under Adjust grid. On wide screens it is behind the main panel's items only. Off unless
  you turn it on.
- The text cursor is black in light mode and white in dark mode.
- Grid options: Spacing and Show on each … fold away until opened, Text spacing has XS and a smaller
  XL, and it sets the room above and below the text too.
- Phones: a dot on the mini player's edge
  marks the place, and the tabs are as tall as the mini player.
- A short press flash on the track you tap or click.
- Download as ZIP: albums, selections, artists, labels and playlists download as their original files,
  in the web app and the Android app (into the phone's Downloads folder). Every item menu has a
  Download group; the separate Download buttons are gone.
- Share links can offer the whole album as a ZIP, in the link's quality, with a limit on the number of
  downloads. Off unless you allow it for that link. The shared page has one Play/Pause button for the
  album.
- Share links can have a view limit: how many visitors may open them.
- Phones: touch and hold selects albums, artists, labels or tracks, taps add more, and one menu acts on
  all of them. It used to open the item's menu, which is now under (…) in the selection card.
- Phones: menus and popovers have a handle to drag them to full screen or closed, and a ×. A menu
  darkens behind the second one it opens, and tapping the parent again closes that one.
- Settings → Appearance: the now playing bar can be filled with the accent colour.
- Grid options: Text spacing, for the lines under the pictures.
- Android app: a tick on the covers of albums that are on the phone, "Downloads only" in the filters of Albums, Artists and Tracks, and a Downloads card in Settings.
- Grid options: Pill size, for the pills on album, artist, label and playlist pictures.
- Settings → Library Tabs: the phone's bottom bar can show icons only, larger.
- How to share albums through a Cloudflare Tunnel with Access in front of the rest of Krill
  (docs/share-links.md).
- Android app: a Cloudflare Access key (service token) on the server address screen, so the app and
  Android Auto reach a server behind Cloudflare Access without a VPN.
- Settings → Tidy values: pick any tag field (genre, label, artist, album artist, composer and
  every other text tag in your library) and Krill groups the values that look like one value
  written differently ("The Trilogy Tapes" and "Trilogy Tapes", "Drum & Bass" and "drum'n'bass",
  accents, punctuation, "Records" suffixes, one-letter typos). Choose the value to keep in each
  group and review one plan for all of them; undoable.
- A Labels tab: every record label on your tracks (the Label tag) as a rounded square, with its
  albums one click away. Give a label a picture (JPEG or PNG); pictures are kept by Krill, not in
  your files.
- Artist and label pictures: Find pictures looks for every artist (an artist.jpg in the album
  folder, fanart.tv, then Deezer) and label (fanart.tv, then Wikidata through MusicBrainz) without
  one; never replaces a picture you chose. Each artist and label page can find, search, upload or
  remove its picture. fanart.tv needs `FANART_API_KEY` on the server; without it the other sources
  are used.
- Image search (album, artist and label menus): pick a cover or picture from Deezer, Apple Music or
  Wikidata results, or paste, drop or choose your own image; an album cover is set through a plan
  you review. Search Google opens a Google search for the album, artist or label in a new tab.
- Every track table (Tracks tab, album and folder pages) resizes its columns, and each header has a
  menu to sort the column and filter it by its values, Excel style (blanks included; dates by
  "in the last … days").
- Batch edits can reorganise the folder path: the changed files then move to where the organiser
  pattern puts them with their new tags, in the same plan. On by default; untick it to only tag.
- The album page has a More (…) menu: Find tags, Batch edit, Cover art, Organise, Convert, Delete.
- Convert files to another format (MP3 CBR or VBR, AAC, Opus, Ogg Vorbis, FLAC, Apple Lossless) from
  the album page, a selection or the Tracks tab, next to the originals or into a library folder by
  pattern, optionally deleting the originals once converted. Tags and covers are copied; undoable.
- Delete albums and tracks: the files move to Krill's trash folder through a plan you review, and
  undo puts them back. Nothing is deleted for good.
- Select several albums (Albums tab) or tracks (album page, Tracks tab) with Ctrl/Cmd-click and
  Shift-click, then edit tags, organise, set covers, convert or delete them together.
- Find tags from a Bandcamp album link. When Bandcamp refuses Krill's requests, paste the album page
  copied from your own browser and Krill reads the tags from it.
- A progress bar and percentage while a plan is applied, such as a conversion.
- Find tags on the album page: search MusicBrainz and Bandcamp for the album, pick a release, and
  review the tags (and cover) it suggests, as MusicBee's Auto-Tag by Album does.
- Organise new files automatically (Settings → Organising and suggestions): new tracks found by a scan
  move to `Artist/Album/01 - Title`, and optionally their old folder is removed (leftover files go to
  Krill's trash folder). Every move is logged and undoable.
- Radio: Map view, and latitude and longitude on stations with a map to pick them.
- Nightly database backups and change log exports into a Windows folder, with retention, status and
  "Back up now" in Settings, a backup before every migration, and `krill restore` (docs/backups.md).
- Jobs page: background jobs and their errors, warnings and errors from the server logs, storage use.
- Rotating JSON log files for the api and worker; slow database queries are logged.
- Security headers on every response and a Content Security Policy for the web app.
- `THIRD_PARTY_NOTICES.txt` in the server image, the web app and the Android and Windows apps.
- Install, upgrade and troubleshooting guide for Windows Server with Docker Desktop (docs/install.md).
- One release workflow that builds the Docker image, the signed Android APK and the Windows installer
  from a `v<version>` tag.
- 10-band equalizer with preamp and clipping protection in the web player, the Windows app and the
  Android app (Android Auto included): built-in presets, your own presets on every device, and the
  active preset kept per device.
- Albums view: art size slider, fields shown under the cover or as pills on it, and icon-only filter
  (by any track field) and sort (by any album field) buttons on albums, artists and tracks.
- Album editor: one dialog with every shared value of an album (or "Mixed"), cover art included.
- Settings → Organising and suggestions: a list of every field name for building file paths.
- Radio and Mixes library tabs. Radio: add stations from Radio Browser or by stream address, with
  genres, mood, style, broadcast hours (ON AIR / OFF AIR) and a popularity tier; play them through the
  server, which shows what is on air. Mixes: save DJ mixes and shows with details fetched from SoundCloud,
  Mixcloud or YouTube and a tracklist.
- Settings → Genres, moods and styles: one list shared by stations and mixes, listing the library's
  genres too; the tag editors suggest genres from it.

### Changed
- Krill's licence is now the GNU AGPL, version 3. Settings links to the source code.
- Health's sections are folded until you open them.
- The menu is a grid: Assistant, Health and Tidy Values, then Downloads, Rescan and Trash, then who is signed in and
  Settings.
- A playlist's page has its picture, name and count again, and opens as a label does.
- The button of the details panel always stays in the page's header.
- A playlist opens with its picture growing into its contents, as albums, artists and labels open; its page no
  longer shows the track count.
- Wide screens: the details panel bounces in a little when you open it.
- Fewer header buttons: one Search button asks whether to search this page or everything, and one View options
  button has Filter, Sort, Grid options or Columns, and Favourites only. Cards | Map and the like are always
  leftmost.
- Phones: Search and View options sit in the top row beside the menu, and the assistant is in the menu.
- Playlists: one button for a new playlist, smart playlist or folder, and Import M3U.
- Find pictures for all artists or all labels moved from their tabs to Settings, Library.
- Filters: the issues to pick from under Issue flags only are folded away until you open them.
- Windows app: installs into Program Files (Windows asks for administrator rights) and removes a copy installed for one user.
- Mixes and radio stations use your library's genres: always in its spelling, also after you change it in your
  files. Their genre box suggests only genres in use, and ";" separates genres there too.
- Local search is always the leftmost button of a page's header. Import M3U, and a playlist's Rename and Delete,
  are round icon buttons.
- The row under the mouse stands out more, everywhere: in light mode it was almost the panel's own colour.
- Phones: the bubble of a running job is the size of the buttons beside it, with their shadow, and loses its ring
  once the job is done.
- With a mouse, a narrow browser window keeps the normal menus instead of sheets from the bottom. A submenu
  with no room beside its menu opens on top of it.
- A tag edit or other file change no longer waits for a library scan: the scan pauses for it. The toast
  says what a change waits for: another change, the scan, or the music drive.
- Phones: Tracks' list has the same cards as an album's tracks. Tracks' Change button is a round icon
  between search and filter everywhere.
- Pill sizes are S, M and L, on a larger control; Text spacing sets the same room above
  the text as below it to the next row.
- Phones: now playing fills the screen, and is one panel with the mini player: pulled down, it shrinks into
  it with the tabs coming up under it, instead of sliding behind them. Tap or pull the mini player up to
  open it. Bigger artwork, the title on the left, a thin seek bar, and one row of plain icons for Chromecast,
  Equalizer, the format, Lyrics and Queue; the arrow at the top closes it.
- Opening an album, artist or label grows its picture from the grid into the page, and back again.
- Year and date fields no longer suggest values.
- Phones: a label's name, counts, (…) and star buttons sit beside its picture.
- Toasts show one at a time; a circle on the corner has how many more are waiting.
- Radio, Mixes and the Feed are filtered with the same rules as Tracks.
- "Reorganise the folder path" starts off and ticks itself when you change a field your folder pattern
  uses.
- Find tags searches MusicBrainz only: Bandcamp refuses searches from a server. A pasted Bandcamp link
  still works, with the page's source.
- Past scans, backups, share links, log entries and a track's history fold away under a heading.
- Grid options: bold and italic sit beside Off, Text and Pill, and Spacing and Show on each … slide open.
- Phones: selecting by touch and hold takes a little longer, the Tracks count sits beside krill, the menu's
  buttons are one row, and the background grid stays put as the page scrolls.
- Phones: a dialog keeps the field you type in above the keyboard.
- Phones: a slightly smaller bottom bar with a shadow, toasts a little higher and see-through,
  and less space above an album's tracks. Track table headers stand out from the rows.
- Item menus list Download just above Delete, and the second row of each field in Grid options always
  fills the width.
- Albums are sorted by date added, newest first, until you choose another order.
- The name is written in lower case everywhere it is a title: krill.
- Phones: a slightly darker page behind the bars, a larger krill, the bottom bar a little higher, and on
  the album page a centred cover and a card with a bigger touch area for each track. Track numbers are
  left aligned.
- The app dims behind open popovers, menus and dropdown lists, and toasts have inverted colours.
- Play on an album or playlist becomes Pause while it plays.
- Settings: each section of an area has its own background.
- The album page puts the cover, buttons, title, album artist, year and label, genre, and track
  count with length in a column on the left, and the tracklist beside it.
- Columns buttons show only their icon. On album pages the Columns button sits after Shuffle and
  the Ctrl/Cmd-click hint is gone. The album art size slider moved into Grid options.
- Find tags retries when MusicBrainz is busy (it often answers 503), and says so when it stays busy.
  Bandcamp now answers automated requests with a browser check; Krill says so instead of "not
  understood" and does not try to get past it.
- The KRILL wordmark has no icon and uses the same type as page titles.
- Choosing a release in Find tags shows the album editor's fields and tracklist with the values the
  files will have; Approve applies them (Review every change… shows the full plan).
- Every page has the library header, "KRILL · Settings" or "KRILL · album name", with search and the
  menu; the corner tab over the content panel is gone.
- Radio's Map view shows only the map, in its own panel filling the page.
- The organiser's default pattern is `{albumartist}/{album}/[{disc}-][{track:02} - ]{title}`.
- Library header: the KRILL wordmark replaces the tab's name, and search and the menu sit at the far
  right of the header on every library page.
- Settings: sections and Settings pages have a Back button, and the cards sit in up to five columns.
- Artists tab: a grid of round pictures (an album cover, or initials) with the same size, spacing and
  field options as Albums.
- Album grid: pills can take the accent or a custom colour, and text fields can share a line
  (Year · Label).
- Album page: show, hide and reorder tracklist columns as in the Tracks tab, saved separately.
- Web library: Albums is the default view; tabs are Albums, Artists, Tracks, Playlists (Home, Recents
  and Folders are gone) and share one row with the page title. Clicking an album shows it in Info.
- The desktop sidebar is gone: a corner tab holds the wordmark, search and a menu (colour mode, sign out,
  Settings). Settings sections open as dialogs from icon cards; Organise, Jobs, History and Health moved
  into Settings. The hidden details panel shrinks to one button.
- Album and artist lists load more as you scroll.
- Album grid: reorder the fields, put pills in any corner, make fields bold, italic or larger, and set the
  spacing between covers. The corner tabs sit flush with the window edges in the accent colour.
- Albums without album artist tags whose folder holds several artists group as "Various Artists" instead
  of one album per artist. Run a full scan to regroup an existing library.
- Tracks in one folder whose MusicBrainz release IDs differ stay one album instead of splitting by ID.
  Run a full scan to regroup an existing library.
- The api container runs `krill migrate` instead of `alembic upgrade head`.
- Android release tags are now the shared `v<version>` tags; `android-v<version>` tags are retired.

### Fixed
- Android Auto: the shuffle button for radio is as white as the buttons beside it.
- The marker on the library tabs no longer sits beside its tab after a reload.
- Changing to another server no longer brings the old one's queue, downloads and unsent ratings along, where they
  would have gone to other tracks. Another address of the same server keeps everything.
- Phones: a running job's bubble no longer blinks when you open an album or go back.
- Android Auto: stations whose picture is an icon, WebP or GIF, or only a web address, now show it.
- Windows app: drag and drop works (queue, playlist albums, tabs, pictures), linking Last.fm opens your
  browser, and the window fits small screens and opens where and as large as you left it.
- Windows and Android apps: the server address starts empty, not with an address inside the app.
- Undo: works on a track total added to an MP3 and on track numbers such as A1, keeps a rating given since,
  and never deletes a file because of a tag named like one of Krill's history markers.
- A drive error no longer stops a whole change or its undo, or leaves it "applying" for good. A new cover and
  tag changes made together in Edit Album are both applied.
- A full disk or a file in use can no longer leave a cut-off or hidden copy behind when Krill moves, renames
  or restores a file.
- Batch edit: Set with an empty box no longer clears the field; use Clear. What you typed but did not add is
  no longer dropped, in Batch edit, Edit album and Edit tags.
- Delete waits until it knows whether the file can be brought back, and says so correctly.
- Convert Library counts again when an option changes while it is counting.
- Closing Find Tags during the search applies nothing.
- Shift+click selects the whole range in long lists, also rows not loaded yet. A right-click no longer acts on
  selected rows that a filter hides.
- "Albums with issues only" shows nothing, not everything, while the issues cannot be looked up.
- Saving one setting no longer puts older values of the others back.
- A scan copes with more than 32,767 files gone at once.
- A changed cover shows straight away. Browsers kept the old one for a day, even after a refresh.
- A PNG cover saved into a folder that has a cover.jpg replaces it, instead of a cover.png that never showed.
- After an update the browser opens the new version of the web app without a forced refresh.
- Phones: the selection bar no longer sits partly behind the now playing bar on phones with a gesture bar.
- Phones: typing in a sheet no longer makes it jump and shrink behind the bar, and the bar appears once,
  in its final place. Dialogs fade in quickly in place of sliding.
- Copying a tag to another field leaves tracks with nothing to copy as they are; it cleared the target.
- Android: an album no longer falls silent between tracks while the phone's screen is off. The phone's own
  player also gets up to 20 tracks ahead.
- Android: casting no longer stops after a track or two once the phone's screen is off. The Chromecast now
  gets up to 20 tracks ahead, and the phone stays awake while it plays.
- The grey text of a hovered, opened or selected track row, and of the playing station's card, stays
  readable in both modes and with every accent.
- Going back from an album, artist or label shows the grid where you had scrolled it to, with its picture
  shrinking back into its place, however far down it was, the same way as from the top.
- Albums, Artists, a label, the Feed and New Releases could take many seconds to open after you had
  scrolled far down them, until the app was restarted: every item loaded before was drawn and asked for
  again. They start from their first page now, and a request that hangs is tried again.
- Android app: the progress bar no longer flicks between 0:00 and the current time.
- Android app: Paste image works again, WebP included.
- Phones: pulling now playing down follows the finger exactly and no longer springs back up as it closes,
  and sheets no longer lag behind the keyboard.
- The folder watcher held the whole server worker up every 30 seconds when the music drive did not allow
  watching.
- Search Spotify searched for the word "albums" in the Spotify app.
- The colour picker's sheet darkens the sheet it opened from.
- Pages could become very slow to load while music played: each playing stream held a database connection
  until none were left. Streams now give it back at once, and covers of a page you left stop loading.
- Tags added to "Tags every track should have" were lost unless saved in the right order; they save at once.
- Find tags failed or took over a minute when MusicBrainz was busy or a scan was running.
- Phones: a track pressed in the Tracks table jumped to the top of the table and back.
- Android app: live radio plays again behind Cloudflare Access.
- Android app: the progress bar no longer stays at 0:00 after the app is reopened while music plays.
- Phones: a tap beside the bottom tabs (in the bar's margin) opens the tab above it instead of nothing.
- Phones: the rows of the column menus in track tables are as large as other menus.
- Toasts have no shadow, and the sheet handle is thinner.
- The equalizer no longer cuts off its sliders and buttons at the sides on phones.
- Casting through Cloudflare Access: the Chromecast now gets links under `/s/cast/` at the Shared Links
  public address. The cast button on Android always opens the device picker, and says why when casting
  fails.
- Android app: it said "Offline" while the server could be reached. It now asks the server first, and
  checks again when it comes back to the front.
- Android app: started without a connection, the bottom bar showed every tab instead of the chosen ones.
- Android app: the page no longer moves up when a menu opens, long dropdown lists stay out of the status
  bar, and each field in Grid options takes two rows at most.
- Share links behind Cloudflare: request limits and the use log go by the visitor's address.
- Find tags seemed to write nothing: a suggested cover went only into the tracks while the album
  page shows the folder's cover.jpg first, and the page did not refresh after a plan. The cover now
  replaces the folder image too, every view refreshes after applying or undoing a plan, and an
  album regrouped by a new title or album artist opens at its new place.
- Converting said "already converted" when the converted files had been deleted to Krill's trash (or
  the conversion undone); only files still in the library count now, and the message names the
  files left out when there are only a few.
- The radio map showed "Access blocked" tiles: OpenStreetMap needs a referer, which Krill's
  no-referrer policy left out. Map tiles alone now send the site's origin.
- Editing tags failed with "Read-only file system": the music folder is now mounted writable by
  default (Krill's read-only mode in Settings still guards it), and the error explains the fix.
- The first full scan of a large library is about 2.5 times faster (album grouping batches its updates).
- The server image no longer carries a 110 MB package cache into the app-data volume.

### Security
- **Before updating:** Krill no longer starts when `APP_SECRET_KEY` is unset or still the example value.
- Creating the owner account needs a setup code that the server writes to its log.
- Sign-in: attempts sent at once are all counted, guessing at other names cannot lock you out, and checking a
  password no longer holds up other requests.
- `krill reset-password` also ends Subsonic app passwords and API keys.
- Requests have a size limit, the API's description pages are off, and refused requests no longer repeat what
  was sent.
- Keys in the addresses Krill asks are no longer logged, and the assistant no longer gets the paths of files
  that could not be read unless you share paths with it.
- Radio: a station's address is checked and used in one step, and an endless playlist is cut off.
- Share links: a play limit can no longer be avoided by skipping the start of a file or by sending
  requests together; the request log hides link tokens, stream signatures and Subsonic sign-ins; and
  a flood of made-up links cannot fill the server's memory.
- Capacitor 8.5.3 (GHSA-rvm3-566m-v7fv: remote content at the app origin) and tar 8 in the build tools.
- serde_json 1.0.157 in the Windows app (RUSTSEC-2026-0649 and RUSTSEC-2026-0650: unchecked RawValue
  from a map, stack overflow on deeply nested input).

### Before this changelog
Milestones M0 to M12 built the server (scan, tags with the safe write path and undo, ratings and play
statistics, change plans, batch edit, organiser, MusicBrainz, playlists, MusicBee import, the
Subsonic API, transcoding, the AI assistant), the web player, and the Android and Windows apps.
See PROJECT.md section 12 for the decisions.
