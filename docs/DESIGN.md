# Krill: Visual Design Direction

Status: v1.0, ready for build. Items to confirm are marked **[Open]**.

## 0. Direction in one paragraph

**Modern post-brutalism with loud, user-changeable accents.** Solid flat surfaces, thick visible outlines, hard offset shadows, bold type, and one loud accent colour that the user picks. Kept "modern" with small rounded corners, generous spacing, careful alignment and restrained use of the accent. No glass, no blur, no gradients, no soft drop shadows.

The layout started from two reference images (desktop and mobile); the visual style is our own post-brutalist take. We take layout patterns and cues, not their artwork, names or logos.

- **Reference A (desktop):** left navigation, view tabs, right context panel (Info, Queue, Lyrics), bottom player bar, album grid with count badges, equalizer overlay.
- **Reference B (mobile):** stone-grey palette, black pill buttons, round outlined icon buttons, large now-playing artwork, circular progress arc, headings mixing bold and light weights.

## 1. Theme and modes

One theme with a **dark mode** and a **light mode**, built from one shared token set. The user chooses the mode (dark, light, or follow system) and picks an accent colour **separately for each mode**.

### 1.1 Dark mode (default)
| Token | Value | Use |
|---|---|---|
| `--backdrop` | `#162427` | Fixed window background |
| `--page` | `#172225` | Phones: the page behind the bars; also the sections of a Settings dialog |
| `--surface` | `#1F2B2D` | Panels: nav, content, context, player bar |
| `--surface-raised` | `#2B383B` | Cards, chips, inputs, buttons |
| `--fg` | `#F5F5F0` | Primary text |
| `--fg-muted` | `#A3ADAE` | Secondary text; in both modes 40% towards `--fg` on a highlighted card or track row |
| `--outline` | `#000000` | 2px outlines on panels and controls |
| `--shadow` | `#000000` | Hard offset shadows |

### 1.2 Light mode
| Token | Value | Use |
|---|---|---|
| `--backdrop` | `#ADACA5` | Fixed window background |
| `--page` | `#D5D3CE` | Phones: the page behind the bars; also the sections of a Settings dialog |
| `--surface` | `#E0DEDA` | Panels |
| `--surface-raised` | `#F2F0EC` | Cards, chips, inputs, buttons |
| `--fg` | `#111111` | Primary text |
| `--fg-muted` | `#575550` | Secondary text |
| `--outline` | `#111111` | 2px outlines |
| `--shadow` | `#111111` | Hard offset shadows |

Both modes map onto shadcn/ui's CSS variables (`--background`, `--card`, `--primary`, `--primary-foreground`, `--muted`, `--border`, `--ring` and so on), so every shadcn component picks them up.

### 1.3 Accent colours (loud, user-changeable, per mode)
- `--accent` is set by the user; `--accent-fg` (text and icons on the accent) is **calculated automatically**, black or white, whichever has the higher contrast.
- **Separate accent for each mode.** Dark mode and light mode each have their own selected accent; switching mode switches accent.
- **Presets** (available in both modes unless noted):

| Name | Hex | Notes |
|---|---|---|
| Electric Blue | `#0266FC` | Default in dark mode |
| Hot Pink | `#FF2E88` | Default in light mode |
| Acid Lime | `#C6FF00` | |
| Signal Orange | `#FF5F1F` | |
| Cyber Yellow | `#FFE600` | |
| Ultra Violet | `#7B2CFF` | |
| Mint | `#00E5A0` | |
| Alarm Red | `#FF3B30` | |
| Dark Grey | `#4F4F55` | Light mode only, and Lively's own in both modes. There is no black accent: its shadow could not be told from it |
| Chalk | `#F5F5F0` | Dark mode only |

- **Custom colour:** hex input plus Krill's colour picker, per mode. The picker (`ui/color-picker.tsx`, used for every colour) is the colour in a circle that opens presets, hue, saturation and lightness sliders and the hex value. If the custom colour has poor contrast against that mode's surface, the settings page shows a warning and a preview, but still allows it.
- Mode and both accent choices are stored in user settings on the server, so it follows the user to the browser, Windows, Linux and Android apps.
- **Style (Settings → Appearance):** Classic, which this document describes, or **Lively**, the website's look: 3px outlines, 5px hard shadows (6px on panels, wide screens only), yellow on hover, and blocks of colour, one for each kind of thing: lime `#C6FF00` for the header with the logo and the phone's top bar; pink `#FF2E88` for the phone's tabs; mint `#00E5A0` for the details panel and for menus, popovers and the lists of selects; orange `#FF5F1F` for the now playing bar, the mini player and the phone's now playing page (the accent instead when Settings colours the bar with it); yellow `#FFE600` for every button: the round ones, black while switched on (not the player's, which are plain icons as in Classic with a dot under one that is switched on; only play has a background, the accent), the settings cards and all of the menu's buttons, white under the mouse. With **Colour the main panel too** ticked (off at first, under the style), the panel behind the albums, tracks and so on takes a lighter shade of the tabs' colour on wide screens and of the details panel's on phones, so that it differs from everything beside it. Track rows are Classic's light grey (`#F2F0EC` on wide screens, `#E0DEDA` on phones and on the plain light panel), never white or a colour. The space around the panels and the sign-in page are never coloured. The blocks have black text and white fields in both modes. Plain icon buttons in lists stay plain. What lies on a block takes the `lively-block` utility; buttons in the player are marked `data-round`. Those five colours are the starting order: each press on Lively gives every block (`--block-1` to `--block-5`) another colour than it had. Lively has accents of its own, one for each mode: dark grey `#4F4F55` until the user picks another (on dark panels beside the blocks, where it cannot be seen, the header's colour takes its place). An accent fills things; icons and focus rings on the blocks stay black. Classic keeps its own accents. All of it is in `index.css` under `html[data-look='lively']`, as other values for the same tokens, so a component needs no Lively variant of its own.
- **Where the accent appears:** active nav item, active tab, primary buttons, play button, slider fills, selected rows (accent at low opacity with an accent left border), focus rings, transcode badge outline, now-playing progress arc. Everything else stays neutral, so the accent stays loud.

### 1.4 Shared tokens
- **Outlines:** 2px solid `--outline` on panels, cards, buttons, inputs and artwork. 1px for table row dividers.
- **Hard shadows:** `4px 4px 0 var(--shadow)` on raised interactive elements (buttons, cards, dialogs); `6px 6px 0` on dialogs and the now-playing artwork. Panels have outlines but no shadow.
- **Press effect:** on press, the element moves `translate(2px, 2px)` and its shadow shrinks to `2px 2px 0`. Tactile, no blur.
- **Radius (modern, not sharp):** panels 12px; cards, buttons, inputs 8px; artwork 6px; chips and tabs fully rounded (pill); round icon buttons 50%.
- **Spacing:** 4px base scale; 12px gutters between panels; generous padding inside panels.
- **Button spacing:** buttons in a group sit 8px apart everywhere (the `button-row` class in `index.css`, or `gap-2`), wrapping when there is no room. Only ghost icon buttons inside a dense row (a table row's tools) may sit 4px apart. One choice out of a few is a `Segmented` control, not a row of buttons.
- **Typography (all SIL Open Font License, self-hosted):**
  - **Space Grotesk:** headings, view titles, now-playing title. Bold, often uppercase for section labels. Mixed weights in one heading allowed (**YOUR** library), from Reference B.
  - **Inter:** body text, track lists, forms.
  - **Heading case:** headings use Title Case: page and dialog titles, Settings area cards and section headings, tab labels, menu group headings, card and panel headings, table column headers (**File Management**, **Add to Playlist**). Minor words stay lowercase mid-title (a, an, the, and, or, but, of, in, on, at, to, for, by, with, from, as, into, vs). Buttons, menu items, body text, descriptions, placeholders, toasts and status notices stay in sentence case; product names keep their own spelling (MusicBrainz, Last.fm).
  - **JetBrains Mono:** technical data such as format, bitrate, sample rate, file paths, tag field names in the tag editor, and the transcode badge.
- **Sizes:** body 14px desktop / 15px mobile; view titles 28–32px; now-playing title 24px desktop / 28px mobile.
- **Motion:** CSS only (tw-animate-css and keyframes in `index.css`), after animate-ui's primitives, with its springs sampled into `linear()` curves. Dialogs (after its Base UI dialog) tip up from `rotateX(-20deg)` and 80% on a soft spring while they fade and sharpen from a blur, the backdrop darkens and blurs in, and the exit reverses in 200ms; sheets slide up. Context and dropdown menus (after its React Aria menu), popovers and tooltips fade and grow from 90% out of the trigger or pointer in 220ms (one motion, `animate-menu-in/out`), their rows slide in from the right 33ms apart, one highlight springs from item to item, and a radio item's dot pops in. Dropdown lists (after its React Aria combobox) do the same: the tag suggestion list, and native selects where the browser lets them be styled (`appearance: base-select`, Chromium; others keep their own list). The highlight behind a chosen tab or option stretches from the one you were on to the one you chose, squashes as it lands and settles, in 450ms (`lib/slide.ts`): in the phone's tabs, where it is a circle behind the icon, in the library tab bar, and in every other tab bar, view toggle and segmented choice, which are the shared `Segmented` control (`components/ui/segmented.tsx`), and a new tab's content fades in from a blur; disclosures (`<details>`) open and close their height; tick boxes give a little under the pointer. **Animations setting** (Settings › Appearance, per device): Follow system (default) stops all motion under `prefers-reduced-motion` (on Windows, "Show animations in Windows" off, the default on Windows Server); On keeps it even then; Off stops it always. It sets `<html data-motion>`, which the 0ms rules in `index.css` key off; there is no other animation switch.
- **Logo:** masters in `docs/brand/`: the mark (a cable k with a neon yellow jack plug), the wordmark, and the app icon (the mark on a near-black `#0F0F10` tile). In the app the wordmark is the `Wordmark` component, drawn in the text colour with the plug in the user's accent; the fixed icons (favicon, Windows, Android) have it in neon yellow, `#C6FF00`; keep it at least 90px wide, and use the mark alone below that. Icons of 32px and less (the favicon, the small Windows sizes) use a heavier drawing with a plain plug, `web/public/favicon.svg`. The PNG and ICO files in `apps/windows/src-tauri/icons/` are rendered from those two SVGs; Android has its own vector copies: `ic_launcher_foreground.xml` (also its one-colour themed icon) and, for the playback notification, `media3_notification_small_icon.xml` (the heavier drawing).
- **Background:** fixed `--backdrop` colour. No album-art tinting, no gradients.

## 2. Desktop and web layout (Windows app and browser) — from Reference A

```
                                                              .------------------------.
                                                              | [Info] [Queue] [Lyrics] [AI] [>|]
+-------------------------------------------------------------+ Context panel          |
| krill  Albums Artists Tracks ...  (page icons) [Search][Menu]|  Info: art, details,   |
|  Content: album grid / track table / artist grid            |   tags (quick edit)    |
|                                                             |  Queue: reorderable    |
|                                                             |  Lyrics: synced        |
+-------------------------------------------------------------+------------------------+
| Art  Title / Artist | shuffle prev [PLAY] next repeat | seek bar | badge | love EQ vol |
+-----------------------------------------------------------------------------------+
```

- **Panels:** solid, 2px outlined, 12px radius, on the fixed backdrop.
- **Sign-in:** buttons first for whoever set up biometrics on this device (accent) and for profiles without a sign-in (Continue as …), then username and Password or PIN. No sign-in is always chosen under a yellow warning with a box to tick, I understand the risk.
- **Health:** one folded section per kind of issue with its count, all closed at first; open, it has Fix all… (a dialog with the choices and what would change) above its findings. Missing Tags instead has chips for the tags to check, each with how many tracks lack it (filled: checked; dashed: offered), and Fill in from MusicBrainz… for several of them at once. Each of its rows has Fix by hand…, an outlined button like Fix all…, whose dialog switches between Batch edit and Track by track (cover, title, path and a text box per track; Enter goes to the next).
- **Tag text fields:** a clear (×) button beside the copy button. On phones the page darkens behind the field being edited.
- **Page header (no nav rail):** every page has one header row: the krill wordmark (always lower case) (back to the library), then the page's buttons. Only Settings and the pages it opens (Jobs, History, Play History, Health, Tidy Values, Downloads, Import from MusicBee) add a dot and the page's title ("krill · Settings"); everywhere else, library tabs and their item pages included, the title is for screen readers only. Library pages add the library tabs after krill; the filled tab says where you are. There is no corner tab. History lists plans waiting for review, failed or partly applied above the changes. Phones leave out the description of Jobs and History, which crowded the top row.
- **Header buttons (`PageToolbar`, one order on every page):** left to right: a tab's view switch (Radio: List | Grid | Map, Mixes: Saved | Feed) always leftmost, then rectangular buttons (Refresh) and status text, Search, the page's other round buttons (Tracks' Change, a wand; New or import; Add…), View options, the assistant and the menu (colour mode, the signed-in user with sign-out, Settings, Rescan Library, Empty Trash). A page leaves out what it has no use for. Round buttons are icon-only with a name and a tooltip. **Search** opens a menu: this page's search ("Search albums"), or Search everything (Ctrl K); a page without a search of its own goes straight to everything. The page's search slides a box open to its left and filters the page as you type; Escape, or the button again, clears and closes it. **View options** opens a menu with Filter…, Sort… (with the current sort), Grid options… or Columns…, and Favourites only where the page has favourites; each opens the same popover or menu as a button of its own would. The button is filled while a filter or Favourites only is on, with how many filters. In the filter, the issues to pick from under Issue flags only are folded away at first. **New or import** on Playlists opens New playlist…, New smart playlist…, New folder… and Import M3U…. Search of everything finds library items, every tab and page, and every Settings section by its controls' names, opening that section's dialog. Phones have Search, View options and the menu in the top bar, and the assistant in the menu.
- **Settings:** seven area cards (the Android app adds Downloads) with a line of description (Appearance, Profiles and Sign-In, Library, File Management, Playback and Streaming, Apps and Services, Backups and Logs), up to three columns. A card opens one dialog with a **Back** button, each section on a background of its own, and links to the area's pages (Jobs, History). A profile that may not change files or the server sees only the areas that are its own. Every section is folded behind its heading and an arrow until pressed or linked to; one alone in its dialog starts open. Only the owner sees Library, File Management, Backups and Logs and Shared Links.
- **Hovered and selected rows** take `--accent`: the raised panel colour with 16% of the text colour, so it stands out from both panel colours in light and dark mode. Grey text on it is darkened (lightened in dark mode) to stay above 4.5:1.
- **Item menus:** albums, tracks, artists and labels share one menu on right-click and on their (…) buttons: parent items in sections with a line between them: Add to playlist, Rate; Go to and More info (one track only), Search; Edit tags, Edit image, Organise, Convert; Share (links for albums; lists and a chart image for playlists), Download; Delete by itself, last. Each opens its actions (a group with one action shows that action itself) to the side, or on top of the menu where neither side has room: just under the parent item (above it near the bottom), which stays in sight, with the menu's icons left free where the window allows. Edit tags has the editors first and, under a line, the title and number clean-ups. The Tracks tab adds Play, Play next and Add to queue above them. Add to playlist opens a dialog with the manual playlists, the one edited last first, a search and a box to make a new one; it asks before adding a track the playlist already holds (Back, Add again, Add the other *n*).
- **Controls:** one size scale for buttons, inputs, selects and segmented controls: 40px (default) and 32px (sm); buttons inside panels, cards and popovers are sm, page-level actions default. Every button is the shared `Button` with one of its sizes; selects use the shared `Select` (its text centred, its arrow a 14px chevron); tick boxes and radios are 16px in the accent. Text is typed into `Input` or `Textarea`, and a box that suggests values is `TagInput`, never a browser `<datalist>`; Radio and Mixes are no exception.
- **Tidy values:** a toolbar with Back, the field (every text tag in the library, with its track count), Find similar values and the matching options as tick boxes. Each group is a bordered row: its tick box (similar-spelling groups unticked and marked **Similar**), its values as pills with track counts (the kept one filled; click another to keep it) and a Keep as box for a different value. A bar at the bottom counts the ticked groups and tracks, holds Reorganise the folder path (off here) and Review changes, which opens the plan review.
- **Selecting several items:** Ctrl/Cmd-click and Shift-click (no Select button) for batch tag edits, organising, converting and deleting.
- **Tracks tab:** dense, virtualised track table with configurable tag columns and multi-column sort. Monospace for technical columns.
- **Track tables (Tracks tab, album and folder pages):** a header's right edge drags to resize (double-click resets); its ▾ button opens sort (A to Z, Z to A) and an Excel-style filter: search, (Select all), (Blanks) and each value with its count, OK and Cancel. A filtered column shows a filled filter icon. Column buttons are icon-only (the Columns icon).
- **Albums tab:** artwork grid; artwork is a rounded square with a 2px outline. Art size and spacing sliders in Grid options; each field (title, album artist, year, genre, format, label, tracks, discs, length) is off, a text line under the cover or a pill in a chosen corner, in the user's order, with bold, italic and size S/M/L/XL (pills S/M/L). Pill size (S/M/L, one wide control) scales every pill at once, and Text spacing (XS/S/M/L/XL) sets how far apart the text lines sit and the room above them, which is the same as the room below them to the next row of covers (Between covers parts the rows only when no text shows). Spacing (between covers, text spacing) and Show on each album slide open under their headings, a maximise or minimise icon at the right. A field's first row has bold and italic beside Off/Text/Pill (filled with the accent when on, the same size either way); its second row has the size, colour and corner. A custom colour is a circle that opens the colour picker. Issue icon (albums) puts a warning icon, in the warning colour, in a corner of covers that break a rule ticked in Settings → Issue Flags; its label lists the problems. Albums start newest first. In the Android app a tick in the accent in the bottom right corner marks an album that is wholly on the phone. A text field can sit on the line before it, after a dot (2018 · Rock). A pill can be plain, the accent, or a custom colour (text in near-black or white, whichever contrasts more). Kept per device.
- **Mixes tab:** two views, Saved and Feed (SoundCloud uploads of followed accounts), each in the Albums cover grid with its own grid options. Covers open the mix's own site in a new tab. Item menus (right-click, and a (…) button that shows over the cover on hover or focus) list the item's own actions flat: Open, Edit, Favourite, Tracklist, Copy link, then Delete for saved mixes; Open on SoundCloud, Save to Saved mixes, Copy link for the Feed. The Feed's round Followed accounts button opens a dialog to follow (username or soundcloud.com address) and unfollow.
- **Radio tab:** three views; Settings, Library Tabs chooses the one it opens in (Last used at first). List (the default): cards with the logo at the left, text lines and pills beside it, genres on a row of their own below, and the star and (…) at the right. Grid: the Albums cover grid with square logos; at first the name and genres under the logo, favourite top left, popularity top right, on air (accent) or off air (plain) bottom left. A click plays or stops the station, and the one playing has the accent ring (in the list: the accent background). List options and Grid options set each view's fields like Albums' Grid options; the list's have no columns, sizes, spacing or corners. Map: every logo at its place.
- **Artists tab:** the same grid and the same view options with round pictures. An artist's picture is their own picture (found or uploaded), else the cover of their newest album with art, else their initials. Settings, Library has Find artist pictures. An artist's page shows the picture with, to its right on every screen, the name, the counts and a More (…) menu: Find picture, Image search, Add/Change/Remove picture, and a Search group (Google, Google Images, Bandcamp, Discogs, RYM, Spotify), as in every item menu.
- **Playlist page:** its picture with its name, count and buttons beside it, as on a label's page, then its contents with a switch, Albums (the default) | Tracks, kept per device. Opened from the grid, the playlist's picture grows into the one on the page and back, as a label's does. Albums is the album grid with the albums in the order they first come up in the playlist; Tracks is the ordered list with its handles. Rename (Edit rules for a smart one), Delete and More (…) are round buttons after Play and Shuffle, with no line under the row. More holds Rename, Move and rank albums, Move to folder, Export M3U, Edit image, Share (album list, track list, chart image), Download and Delete; a right-click on the playlist's cover opens the same menu. In Albums a mouse drags a cover to its new place; Move and rank albums… does it with up and down arrows and Save, for touch and the keyboard; Number the albums there makes the playlist a ranking, with a round accent tag on the top left corner of each cover, half off it. On phones Play (as wide as Pause) and Shuffle always share one row beside the picture, which gets smaller on narrow phones. Chart image… opens a preview with Copy and Save. An album's and a track's menu there start with Remove from playlist.
- **Playlists tab:** the cover grid. A playlist's picture is the user's own, else its first four albums' covers in a square (fewer than four: the first one), else an icon. Folders come first, in a grid of their own, as a folder with up to three of its playlists' pictures on it; one level only. An open folder has a Back button, its name and a More menu above its playlists. The search looks in every folder.
- **Track rows on wide screens:** each row is a raised card with 8px corners, 44px tall and 4px apart, under a lighter header card. The first column is always the album artwork (36px), in the Tracks tab, album and folder pages, playlists and the queue; it is not in the column chooser.
- **Album page:** the header shows krill and the library tabs only (the title is in the left column). A left column (18-20rem on wide screens, sticky; stacked above the tracks on narrow ones) holds, top to bottom: the cover at the column's full width; Play, Shuffle, Columns (icon), More (…: the item menu, Download included); the title; the album artist; year · label (the label links to its page); genre; tracks · length; then every issue rule the album breaks. The tracklist fills the rest of the width. The tracklist has the Tracks tab's column chooser (show, hide, reorder), saved to the account separately from the Tracks tab. Play reads Pause while a track of the album plays. Phones show #, Title and Time (and Artist when the album artist is Various Artists or VA), centre the cover, buttons and details, and give each track a card of its own at least 56px tall; # is 38px wide (three digits), 52px on albums of several discs.
- **Labels tab:** each record label as a rounded square (its picture, or its initials) with its name and album count; Settings, Library has Find label pictures. A label's page shows its picture with the same More (…) menu as an artist's and a star button like it, both under the label's name and counts to the right of the picture, then its albums in the album grid. A favourite has a star in the picture's top left corner; Favourites only in View options shows those, and Favourites first is a sort.
- **Context panel:** collapsible and resizable. It slides in and out from the right in 320 ms while the main panel gives way in the same movement, slowing to a stop without a bounce. Its button is an accent-filled circle, always the rightmost of the page's header row, whether the panel is open or not. Info tab shows artwork, file details (monospace), rating, and editable tags; full editor opens in a dialog.
- **Player bar:** large accent play button with hard shadow; **Original / Transcoded** badge next to the time. The **sleep timer** is a moon beside Chromecast (also on the radio bar and in now playing), filled in the accent while it runs; its menu and tooltip say when it stops.
- **Auto-DJ:** the infinity sign, everywhere: a pressed-in button in the queue's head (accent when on), on rows it added (muted), Play similar in menus, and beside Play History across the foot of the menu's tiles. Its dialog has Play anything, then decades and genres as small outlined buttons.
- **Play History:** totals in three outlined tiles for the chosen period (segmented), then top tracks, albums and artists side by side (phones: under each other), then every play, newest first. Rows are plain: picture, name, and the plays or the time in muted text.
- **Equalizer:** opens as an overlay on the context panel (see section 4).
- **Assistant tab (AI):** chat in the context panel. Proposals appear as outlined cards with a summary (for example "Change genre on 142 tracks"), a **Review changes** button that opens the dry-run diff dialog, and Approve / Reject buttons. Approve uses the accent; nothing is applied from the chat itself. Also reachable from Ctrl+K. Pictures are added with a button or pasted, and wait as small tiles with a × above the text; a yellow note says when the model takes none. The list of chats has pinned ones first; a name takes two lines at most, then …, and its (…) renames, pins or deletes it.

## 3. Mobile layout (Android app) — from Reference B

- **Now playing:** large rounded-square artwork with a 2px outline and hard shadow; a thick, full-width **seek bar along the bottom** above the controls (accent fill, outlined track, elapsed and total time either side) that the user can tap or drag to change position, with a larger thumb and time preview while dragging; bold Space Grotesk title; round outlined icon buttons; accent play button.
- **Phone shell (web and Android, under 1024px):**
  - **Top row:** krill on the far left, then round Search, Assistant and Menu (☰) buttons at the right. Menu is the same on every screen size: the colour mode, then tall buttons, icon over name, in rows of three: Assistant, Health, Tidy Values; Downloads, Rescan (new, changed and missing files; its message has the progress, Cancel and what was found), Trash. Play History, a button over the whole width. Below them two halves: one button in two parts, 2:1 (the username, which opens Profiles and Sign-In; Sign out), and Settings. A read only profile has no Health, Tidy Values, Rescan or Trash, one that may not delete has no Trash (decision 192). On Tracks the number of tracks stands beside krill. The HTTP and read-only banners sit under it, one line each.
  - **Row two:** the page's own round buttons other than Search, + (Add…, New or import) and View options, which are in row one (Change, Followed accounts), right-aligned; rectangular actions go at its left. Library pages have no bar behind row two: its buttons float over the page as it scrolls. View toggles (Radio's Cards/Map, Mixes' Saved/Feed, Tracks' List/Table) sit at its far left, icons only, 40px tall. Raised round buttons on phones are 40px, as tall as the rectangular ones. Settings areas keep the bar and show their title there. A page with no tools has no row two, and it takes no room.
  - **Bottom block:** raised a little above the screen edge, one outlined panel with the buttons' hard shadow holding the mini player (only while something plays) above the bottom navigation. The navigation lists the library tabs the user shows (Albums, Artists, Labels, Tracks, Playlists, Radio, Mixes, New), icon over a short label or larger icons alone (Settings, Library Tabs), each at least 44px wide; tabs that do not fit go under More.
  - **No main panel:** the grids and lists are not boxed. The document scrolls, and the content passes behind the sticky top rows and the bottom block.
- **Library:** album and artist grids in a chosen number of columns; track list rows.
- **Grid options on phones:** columns as a 1, 2, 3, 4 choice (default 2), and spacing as 0, 4, 8, 12, 16, 24px, instead of the desktop sliders.
- **Track rows on phones:** the Tracks tab has two views. List (the default): 56px rows of title over artist · album with the time at the right; it never scrolls sideways. Table: like an album's tracklist, a raised header card, then a card per row (56px, 8px apart), title, artist and time by default. Its columns are shown, hidden and reordered with the Columns button, and kept apart from the desktop's; Artwork (off by default) can only be the first; the title takes the room the others leave, and the table scrolls sideways when they need more. A tap plays from that row.
- **Tabs and mini player:** the same height, 68px, so the play button's shadow stays clear of the bar's edge. A tap in the bottom block's margin goes to the tab above it.
- **Now playing on phones:** the whole screen, over the krill row and the tabs (the plain HTTP warning stays). Top row: a down arrow, "From the album" and its title, More (…). Then the artwork in all the room the rest leaves, title and artist on the left, a 6px seek bar with the times under it, the controls spread over the width, and one row of plain icons: Chromecast, Sleep timer, Equalizer, the format tag, Lyrics, Queue. Only the play button is filled. It and the mini player are one panel: pulled down it follows the finger and shrinks into the mini player's exact place, the artwork into its thumbnail, with the tabs hanging from its lower edge; the controls fade first and the mini player's fade in last. Past a quarter of the way, or flicked, letting go carries on (320ms), else it goes back. A tap or a pull up on the mini player is the same in reverse. A dot half above the mini player's top edge marks the current place. While it shrinks it takes the mini player's colour over the first 60% of the way, so none of the view's colour is left when the bar appears.
- **Opening an album, artist or label (all screens):** its picture grows from the grid into the page's own (320ms) while the pages cross-fade, and shrinks back when that picture is on screen on the way back. On phones an album's cover pulled down from the top of its page closes it: the cover follows the finger and shrinks while the rest fades, and past 130px, or flicked, letting go sends it back into the grid from there; else it springs back (220ms).
- **Press flash:** a tapped or clicked track row flashes brighter and slightly smaller for a quarter second (not with reduced motion).
- **Caret:** the browser's own, at its normal size, black in light mode and white in dark mode, never the accent.
- **Typing on touch screens:** a field in a sheet, or one the on-screen keyboard would cover, moves into a bar docked to the top of the keyboard, edge to edge with a 2px line on top: its name (13px), then the field and a filled Done button (64 × 40px). Suggestions are a row of pill chips (40px) on top of the bar that scrolls sideways. The page is not dimmed; a dashed box marks the field's place, and a tap on another field moves the bar to that one. The sheet behind keeps its place and size, and the bar fades in (120ms) once the keyboard has stopped, where it stays, also from one field to the next. Done, a tap outside the sheet, or closing the keyboard, puts the field back. Searches stay where they are.
- **Copying a tag:** every tag box in the edit forms ends in a copy symbol while it has text; it turns into a tick for a moment.
- **Rating:** Rate… in an album's or track's menu opens five 48px stars, half stars included; a star saves and closes. The stars up to the one pressed pop one after the other (transitions.dev's rating stars; not with reduced motion). An album's page shows its own stars under the title.
- **Background pattern (Settings → Appearance, off by default):** squares, dots, lines, diagonals or diamonds in the accent behind the items of the main panel (not its header row, the details panel or the space around the panels; phones: the whole page), 10px in from the top left: square size 28px, line width 1px and opacity 100% to start, each adjustable, with Reset. It stays in place while the page scrolls.
- **Touch and hold** (650 ms) selects an album, artist, label or track; taps then add and remove others. A card above the bottom block shows the count, a (…) with the menu for the selection (one item: its full menu) and an ×, and in Albums a button that selects everything the filters match; Android's Back clears it first. Playlists, stations and mixes have no selection, so there a hold opens the menu. With a mouse it stays right-click for the menu and Ctrl- or Shift-click to select.
- **Fast scroll (Android app only):** while a long list scrolls, a small half circle (28 by 56px, outlined, up and down arrows) sits on the right edge at the place in the list and fades 1.2s after. Held, it takes the accent and drags through the list.
- **Sheets:** under 768px every dialog, popover and menu opens as a bottom sheet (with a mouse, menus stay the desktop's at any width): full width, rounded top, a grab handle and a plain × at the top, safe-area padding. Dialogs fade in in place (120ms) and open once their data is there, so a form never grows or slides while it opens. The handle drags the sheet up to the full screen, back, and down to close it. Menu rows are 48px, and a parent item opens its actions as a second sheet over the darkened first one, as does a colour picker; tapping the parent again closes it. Fields are not focused when a dialog opens on a touch screen, so the keyboard does not cover it. With the keyboard open, a sheet ends above it and the field being typed in moves to the middle. The app dims behind any open popover, menu or dropdown list and does not move. Nothing opens under the status bar: dropdown lists end below it and scroll.
- **Past lists:** scans, backups, share links, log entries and a track's history sit folded under a heading with their count (`ui/fold.tsx`).
- **Toasts:** inverted, dark on light and light on dark, so they stand apart from the page; 80% opaque, no shadow, just above the bottom block. One at a time: a circle in the accent on the top right corner has how many wait. A press on one never closes the popover, menu or dialog behind it, and a running job's can be swiped away or closed; its outcome still shows. Settings, Appearance, Notifications (per device) swaps the toasts of jobs for a **bubble**: a circle with the round buttons' hard shadow, 40px on phones like the buttons beside it and 48px on wide screens, the items left inside a progress ring, then plain green with a tick and no ring. Phones have it at the top left, moving the top row over, and it opens into the toast along the top; wide screens have it at the bottom right. Errors and warnings open themselves; one-off messages stay toasts.
- **Touch targets:** on touch screens every button has a hit area of at least 44px, through an invisible `::after`, without changing how it looks.
- **No sideways scrolling** anywhere, except inside a table with many columns. A single-column grid always uses `grid-cols-1` (minmax(0,1fr)), so long text truncates and never widens the page.
- **Queue and lyrics:** bottom sheets (shadcn Drawer) with an outlined top edge.
- **Mini player:** the top of the bottom block, above the navigation, while something plays. Settings, Appearance, Now playing bar fills it (and the desktop player bar) with the accent; its text takes the colour that reads on the accent and its play button the panel colour. It grows into now playing. While paused it can be swiped away to either side, which stops and clears the queue.
- **Assistant:** bottom sheet from the library screen, same proposal cards and review flow as desktop.
- **First-run and login:** mixed-weight heading, short line of text, full-width accent pill button with hard shadow. Server URL field first.
- **Not used:** the "choose your favourite artists" onboarding from Reference B (a streaming-service pattern).
- **Android Auto** draws its own interface; we provide the browse tree and artwork only.

## 4. Equalizer (nice-to-have)
- Graphic equalizer, 10 bands (31 Hz to 16 kHz), ±12 dB, plus preamp.
- Built-in presets (Flat, Bass Boost, Treble Boost, Vocal, Rock, Pop, Jazz, Classical, Dance) and user-saved presets.
- Bars drawn as chunky outlined sliders with accent fill, in keeping with the style.
- Saved presets belong to the user and are available on every device; the **active preset is chosen per device** (for example one for the car, another for headphones), stored on the device and reported to the server.
- Implementation: Web Audio filters in the web engine; a Media3 audio processor in the Android native engine, so it also applies in Android Auto.

## 5. shadcn/ui component mapping

shadcn/ui is used wherever a component fits. The theme and modes are applied by overriding shadcn's CSS variables and adding the outline, shadow and press-effect styles to the base variants.

| UI element | shadcn/ui component |
|---|---|
| View tabs | Tabs (pill variant) |
| Toolbar buttons, chips | Button, Toggle, ToggleGroup |
| Search | Input; Command (Ctrl+K quick search) |
| Sort | DropdownMenu |
| Track table | Table + TanStack Table + TanStack Virtual |
| Right-click actions | ContextMenu |
| Context panel | Resizable, ScrollArea, Tabs |
| Tag editor | Dialog (desktop), Drawer (mobile), Form, Input, Select, Combobox |
| Batch edit and organiser dry-run | Dialog + Table |
| Seek, volume, equalizer | Slider |
| Transcode and format labels | Badge |
| Icon button hints | Tooltip |
| Album and artist cards | Card, AspectRatio, Skeleton |
| Mobile queue and lyrics | Drawer / Sheet |
| Notifications, job results | Sonner |
| Settings, theme and accent | Form, Switch, RadioGroup, Separator, Popover |
| Colour picker | Popover with the presets, three range sliders and a hex field; no library |
| Job progress | Progress |
| Assistant chat | ScrollArea, Textarea, Button, Card (proposal cards), Badge (pending proposals) |

## 6. Accessibility

- Body text meets WCAG AA (4.5:1) against its surface in both modes.
- Accent foreground is computed for contrast automatically; custom accents with poor contrast trigger a warning.
- The accent is never the only signal: active states also use weight, outline or an icon.
- Full keyboard navigation for the table, tabs and player; visible focus rings (3px, accent coloured, offset).
- Hard shadows and outlines are decorative; layout and meaning do not depend on them.

## 7. Decisions

| Topic | Decision |
|---|---|
| Style | Modern post-brutalism: flat, outlined, hard shadows, bold type |
| Theme | One theme with dark mode (default) and light mode; follow-system option |
| Accents | Separate accent per mode; loud presets plus custom colour; synced across devices |
| Artwork shape | Rounded squares everywhere |
| Background | Fixed colour per mode |
| Equalizer | Nice-to-have; active preset per device |
| Mobile progress | Draggable full-width seek bar along the bottom of now playing |
| Phone shell | Top row with menu, row two for page tools, library tabs and mini player in one bottom block, no main panel, sheets for dialogs and menus, 44px touch targets |
| Component library | shadcn/ui wherever it fits |

## 8. Open questions

None at present. Key screen mockups to be agreed before M3.
