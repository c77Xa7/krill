# Phone layout audit (web/src, rendered)

Date: 2026-12-11. Commit audited: `0ee5900` (main after the UI polish merge).
Method: `/impeccable audit`, rendered. Judged against `docs/DESIGN.md` 3 (mobile, Reference B) and 2 (Controls).

**How it was checked**
- The API ran on a throwaway database (`krill_mobileaudit`) with the generated test library (`scripts/e2e_server.py`). Vite proxied to it. The live containers were not touched.
- A Playwright script opened 55 pages and states at 375×812, 390×844 and 768×1024. It used Chromium with `isMobile`, `hasTouch` and reduced motion. It took a screenshot of each one and measured four things:
  - page overflow
  - controls past the screen edge
  - tap targets under 44px
  - truncated text and popover positions
- Long-press was tried in the built-in browser with synthesized touch pointer events. A real phone was not used.
- The script is in the side-session notes folder (`mobile-audit-capture.mjs`), so the same states can be shot again after the fixes.

**Screenshots** are in [`docs/mobile-audit/`](mobile-audit/). They are 375×812 unless the name starts with 390 or 768.
- The plain shots hide the two status banners, so each layout is judged on its own.
- The `banners-*` shots show the same page with the "Insecure connection" and "Read-only mode" banners. You see the first in a plain-HTTP session. The second shows while read-only mode is on, which is the default.
- A `*-full` shot is the whole scroll height of the page.

**Out of scope or not verified:**
- No real device was used, so safe areas, the keyboard and edge-to-edge (F15) need a check on the phone.
- The Genres tab named in the brief does not exist: the library tabs are `settings/library-tabs.tsx:29`. Folders (`/folders`) was checked instead.

## Audit health score

| # | Dimension | Score | Key finding |
|---|-----------|-------|-------------|
| 1 | Accessibility | 3 | Sheets have labels, roles and focus handling. Targets of 24–32px are common (F6). |
| 2 | Performance | 4 | Nothing phone-specific found |
| 3 | Theming | 4 | The tokens hold at every size. Both modes look the same as on desktop. |
| 4 | Responsive design | 1 | Now playing is wider than the screen (F1). Grids show one cover per row (F2). Submenus open off-screen (F3). Taps on tracks don't play (F7). |
| 5 | Implementation integrity | 3 | The phone shell (top bar, mini player, bottom nav, sheets) is coherent. The gaps are where desktop components reach the phone unchanged. |
| **Total** | | **15/20** | **Good, but the phone layout needs its own pass** |

**Implementation integrity verdict: pass.** The shell is a real phone design: the top bar, the mini player above the bottom nav, and the Queue, Lyrics, Equalizer and Assistant bottom sheets with an outlined top edge.
- Not one page scrolls sideways at 375, 390 or 768. `docOverflow` is 0 in all 206 captures.
- The detector found one item in `components/ui`, `shell`, `player` and `browse`: "border accent on rounded" at `sheet.tsx:25`. It is a false positive, because the outlined top edge is specified in DESIGN.md 3.
- The problems come from desktop components that phones get unchanged: side submenus, anchored popovers, centred dialogs, 32px tool buttons, tables, and click/double-click/Ctrl-click actions.

Counts: P0 0 · P1 7 · P2 12 · P3 3.

---

## Owner's phone layout (2026-12-11): this replaces DESIGN.md 3 where they differ

The owner set these after the first draft, and they come before the findings below. "Today" is what the screenshots show.

| # | Owner requirement | Today | Change | Where |
|---|---|---|---|---|
| O1 | The bottom nav shows the library tabs (Albums, Artists, Labels…). | Library, Playlists, Settings (and Downloads in the app). The tabs are a sideways-scrolling strip in each page header ([albums](mobile-audit/albums.jpg)). | The bottom nav lists the tabs the user shows (Settings › Library tabs), in their order, as icon plus short label. The header strip goes on phones. All eight fit at 375px without scrolling, about 44px each, with labels at 10–11px and "New Releases" shortened to "New". If more tabs ever don't fit, the last slot becomes "More" (a sheet), never a sideways scroll (O7). Settings and Downloads move to the menu (O2). | `shell/mobile-nav.tsx:58-96`, `browse/parts.tsx:97` |
| O2 | Top row, left to right: KRILL, then round buttons for search, the assistant and the menu (burger) at the far right. | KRILL, Search, Assistant; no menu on phones. | Add the desktop `AppMenu` (colour mode, user and sign-out, Settings) to `MobileTopBar` after the assistant. It also gets Downloads in the Android app. The sign-out row at the foot of Settings (`app-shell.tsx:58-70`) is then not needed. | `shell/mobile-nav.tsx:15-27`, `shell/app-menu.tsx:28` |
| O3 | Row two holds the selected tab's own round buttons. | Tools wrap beside and under the tab strip, sometimes a lone button on a third row ([tracks](mobile-audit/tracks.jpg), [mixes](mobile-audit/mixes.jpg)). | Row two is the page's `PageToolbar` without search, assistant and menu (row one has them). It is right-aligned in DESIGN.md 2's fixed order and never wraps. **Open:** the rectangular controls (Tracks "Change", New Releases "Refresh", Mixes "Saved \| Feed", Radio "Cards \| Map") would sit at the left of row two. Tracks would then need about 360px, so Change goes in as an icon button. | `shell/page-toolbar.tsx:52`, `browse/parts.tsx:85-118` |
| O4 | The grid or list has no outlined section; it scrolls freely behind the top rows and the bottom block. | `main` is a `panel` (2px outline, 12px radius) inside 12px shell padding ([albums](mobile-audit/albums.jpg)). | Under `lg`, `main` loses `panel`. The top rows and the bottom block are `fixed`, solid `--surface` with a 2px outline edge (no blur, DESIGN.md 0). Content scrolls in the document, with top and bottom padding equal to the rows' heights (measured with a ResizeObserver into CSS variables), so nothing starts hidden. This also gives back the 28px of panel border and padding (F9). | `shell/app-shell.tsx:38-71`, `index.css` (`.panel`) |
| O5 | While a track plays, the now-playing bar sits above the nav, in the nav's section, floating over the content. | The mini player is a separate panel, always shown, even "Nothing playing" ([albums](mobile-audit/albums.jpg)). | One fixed bottom block: the mini player only while the queue has a track, then the nav, in one outlined surface with the safe-area padding at the bottom. On Now playing the mini player stays hidden, as it does now. | `shell/app-shell.tsx:77-80`, `player/mini-player.tsx` |
| O6 | Grid options use counts, not sliders: columns (and rows) for size, and a range of numbers for spacing. | Two range sliders, "Album art size" and "Spacing" ([albums-grid-options](mobile-audit/albums-grid-options.jpg)). | On phones a `Segmented` "Columns 1 · 2 · 3 · 4" and a `Segmented` "Spacing 0 · 4 · 8 · 12 · 16" (px), both 44px tall. The column count is stored per device beside the current size, and it replaces F2's automatic two-column fix. "Rows" has no meaning for a vertical grid, so it is left out unless the owner means something else. **Open:** whether desktop also gets counts. | `browse/view-controls.tsx:224-240`, `browse/cover-grid.tsx:218` |
| O7 | Nothing scrolls sideways except multi-column tables. | Sideways scrolling now: the library tab strip (on every library page), the Edit Album form (F5), and two tables, Tracks and Settings › Recent scans. The page itself never scrolls sideways. | The tab strip goes (O1). Edit Album is fixed by S5. Tracks (outside F12's phone rows) and Recent scans are tables and may scroll. Clipped content that does not scroll is fixed too: now playing (F1), submenus (F3), popovers (F4). A Playwright check asserts `scrollWidth <= clientWidth` for the document and every non-table element on each phone page. | |
| O8 | Run an impeccable audit on the phone view when it is done. | | The last Phase 2 step: rerun the capture script at 375/390/768, run `/impeccable audit`, and append the result here. | |

**Findings this replaces or changes:**
- **F9** (chrome): replaced by O2–O5. Only the shorter banners are left, and they sit in the fixed top block.
- **F10** (active tab off-screen): goes away with O1, because the tab strip leaves phones.
- **F11** (bottom nav marks nothing): becomes "the bottom nav marks the current tab". Pages outside the library (Settings, Jobs, Health and others) mark none, and the menu button gets the current-page state instead.
- **F2** (one column): replaced by O6's column count. The default is 2 on phones.
- **S6**: becomes the O4 shell (no main panel, fixed top and bottom blocks) plus the viewport meta and safe areas (F15).

Phase 2 also updates DESIGN.md 3: Library, Mini player and the top bar. PROJECT.md gets a decision row for the phone layout.

---

## Shared fixes first (one component change each)

| Shared fix | Solves | Where |
|---|---|---|
| **S1. `DialogContent` becomes a bottom sheet under `md`**: `inset-x-0 bottom-0`, rounded top, max height `92dvh`, bottom padding `env(safe-area-inset-bottom)`, a sticky footer for its buttons, and no auto-focus of the first input on touch. | F5, F16, F18, the F8 footer, and the phone half of every dialog (29 uses in 22 files) | `components/ui/dialog.tsx:21` |
| **S2. `PopoverContent` becomes a bottom sheet under `md`.** Radix Popover keeps its trigger and focus handling; only the content is restyled and placed. | F4 (filter, grid options, columns, column filter, sort and grid of every library tab) | `components/ui/popover.tsx:10` |
| **S3. Item menu as a drill-down sheet on phones.** Parent rows open their actions in the same sheet with a Back row. The rows are 48px. Long-press and the (…) button both open it. | F3, F13 | `shell/item-actions.tsx:86`, `components/ui/menu.tsx:118,161` |
| **S4. `Button` gets a 44px hit area on coarse pointers** (an invisible `::after` with a negative inset). It looks the same, the 40/32px sizes stay, and other controls keep their spacing. | most of F6 (every `icon-sm`/`sm` button, about 240 uses) | `components/ui/button.tsx:8` |
| **S5. Grids without a `minmax(0,1fr)` column.** One rule in the house style: a single-column grid gets `grid-cols-[minmax(0,1fr)]`, and `Input` gets `min-w-0`. | F1, F5 (Edit Album) | `player/now-playing-page.tsx:27`, `plans/plan-dialogs.tsx:693`, `components/ui/input.tsx:20` |
| **S6. Phone shell (owner layout O1–O5).** No outlined main panel; fixed top block (KRILL, search, assistant, menu; then the tab's tools) and fixed bottom block (mini player while playing, then the tab nav); safe-area padding and the viewport meta. | O1–O5, F9, F10, F11, F15 | `shell/app-shell.tsx:38`, `index.css:523`, `index.html:6` |

---

## Findings, most important first

### F1 [P1] Now playing is wider than the screen, and its controls are below the fold
- **Page:** Now playing. **Screens:** [now-playing](mobile-audit/now-playing.jpg), [banners-now-playing](mobile-audit/banners-now-playing.jpg), [768-now-playing](mobile-audit/768-now-playing.jpg).
- **Where:** `features/player/now-playing-page.tsx:27` (`grid gap-8 p-4`, with no column template under `lg`), `:25` (`PageHeader`).
- **What:**
  - The single implicit grid column takes the width of the `truncate` subtitle ("Edge Case Ensemble · Questions? Answers: All*"). The cover, the title, the subtitle and the Download button run past the panel's right edge and are clipped.
  - `PageHeader` draws an empty 34px bordered strip, because the title is sr-only and phones keep the tools in the top bar.
  - At 375×812 the transport row only just fits. Equalizer, Queue and Lyrics need a scroll. With the banners on, the seek bar and the play button are entirely off-screen.
  - DESIGN.md 3 wants big art with the seek bar and controls under it, all on one screen.
- **Fix:**
  - Use `grid-cols-[minmax(0,1fr)]` (S5).
  - Leave out `PageHeader` under `lg` (keep the sr-only `h1`).
  - Size the cover by height as well as width: `w-full max-w-[min(420px,42dvh)]`.
  - Put Queue and Lyrics on the transport line as round icon buttons, and put Equalizer and Download in a (…) menu. The whole view then fits in 812px above the bottom nav.

### F2 [P1] Library grids show one huge cover per row on phones
- **Pages:** Albums, Artists, Labels, Mixes, Mixes Feed, New Releases, and the artist and label pages. **Screens:** [albums](mobile-audit/albums.jpg), [albums-full](mobile-audit/albums-full.jpg) (8 albums are 3,700px tall), [390-albums](mobile-audit/390-albums.jpg), [artist-full](mobile-audit/artist-full.jpg). For comparison, [768-albums](mobile-audit/768-albums.jpg) shows four columns.
- **Where:** `features/browse/cover-grid.tsx:218`, with the default `size: 160` at `:137` and `:153`, `radio/mixes-page.tsx:109` and `radio/feed-view.tsx:49`.
- **What:**
  - The phone's content box is about 299px wide (375 less 76px of shell, border and `page-head` padding). Two 160px columns don't fit, so `auto-fill` gives one column of 299px covers.
  - The Grid options slider can make it smaller, but the default is the first thing the owner sees. The size is kept per device, which leaves the desktop size wrong on a phone.
  - DESIGN.md 3 asks for an "album grid".
- **Fix:** under `sm`, cap the track minimum at half the row: `minmax(min(var(--grid-size), calc(50% - var(--grid-gap) / 2), 100%), 1fr)`. Phones then always get at least two columns, and the user's size still applies when it is smaller. Use a smaller gap under `sm`.

### F3 [P1] Item submenus open off the left edge of the screen
- **Pages:** every item menu (album, artist and label covers, track rows, album More). **Screens:** [albums-item-menu](mobile-audit/albums-item-menu.jpg), [albums-item-menu-edit](mobile-audit/albums-item-menu-edit.jpg), [tracks-item-menu](mobile-audit/tracks-item-menu.jpg).
- **Where:** `components/ui/menu.tsx:118` and `:161` (`SubContent sideOffset={4}`), `features/shell/item-actions.tsx:86`.
- **What:**
  - On a long-press the root menu opens at the finger (x189, 192px wide) and runs 6px past the right edge.
  - "Edit tags ›" opens its submenu on the left at x = −95, so "Edit album…", "Batch edit…" and "Renumber tracks…" are cut to "…m…", "…it…" and so on.
  - A submenu that opens on hover or by sliding sideways is a desktop pattern. Phones have no hover, and the rows are 36px.
- **Fix (S3):** under `md`, render `ItemMenu` and `MoreMenu` as a `Sheet` with a drill-down list:
  - The parent rows (Edit tags ›) replace the list with their children, plus a Back row.
  - The rows are at least 48px, with the same icons and order as DESIGN.md 2 "Item menus".
  - One component serves every item type.

### F4 [P2] Toolbar popovers are anchored desktop popovers on a phone
- **Pages:** Albums, Artists, Labels, Tracks, Radio, Mixes and New Releases (filter, sort and grid options), and the Tracks columns and column-header filter. **Screens:**
  - [albums-grid-options](mobile-audit/albums-grid-options.jpg) is 609px tall and covers the mini player and the nav.
  - [albums-filter](mobile-audit/albums-filter.jpg) and [tracks-columns](mobile-audit/tracks-columns.jpg).
  - [tracks-header-filter](mobile-audit/tracks-header-filter.jpg): its OK button sits over the mini player.
  - [banners-tracks-header-filter](mobile-audit/banners-tracks-header-filter.jpg): with the banners it starts at y = −50, so the sort rows are off the top.
- **Where:** `components/ui/popover.tsx:10`, `browse/view-controls.tsx:103,224`, `tracks/columns.tsx:272`, `tracks/column-filter.tsx:157`.
- **What:** the content is anchored to a 32px trigger in the header, which leaves 340–480px under it. Tall content flips, or overflows past either edge. It covers the mini player and the nav, and nothing shows you can drag it away.
- **Fix (S2):** under `md`, `PopoverContent` renders as a bottom sheet with a grab handle, a title (from `aria-label`) and an internal scroll. The sort `DropdownMenu` becomes a sheet of 48px radio rows.

### F5 [P1] Dialogs are centred desktop dialogs on phones, and Edit Album is clipped
- **Pages:** the tag editor, Edit Album, Batch Edit, Organise, plan review, Add to Playlist, Settings areas, and every other dialog. **Screens:** [album-tag-editor](mobile-audit/album-tag-editor.jpg), [track-tag-editor](mobile-audit/track-tag-editor.jpg), [batch-edit](mobile-audit/batch-edit.jpg), [organise-review](mobile-audit/organise-review.jpg), [add-to-playlist](mobile-audit/add-to-playlist.jpg).
- **Where:** `components/ui/dialog.tsx:21`; Edit Album at `plans/plan-dialogs.tsx:693` (`grid gap-3`, no column template under `sm`).
- **What:**
  - DESIGN.md 5 maps the tag editor to "Dialog (desktop), Drawer (mobile)". Every dialog stays a 343px centred card with a 6px hard shadow.
  - The action buttons sit wherever the content ends. Long forms need a scroll inside a box that is itself floating.
  - In Edit Album every input runs about 30px past the dialog's right edge and is clipped. The grid column takes the inputs' intrinsic width (F1's bug again).
- **Fix:** S1. Under `md`, `DialogContent` becomes a full-width bottom sheet:
  - The grab handle and title come from `SheetContent`.
  - `max-h-[92dvh]` and safe-area bottom padding.
  - A `DialogFooter` slot that sticks to the bottom for Apply, Review moves and Save.
  - S5 for the Edit Album grid, and `min-w-0` on `Input`.

  Desktop keeps the centred dialog and its motion; sheets slide up per DESIGN.md 1.4.

### F6 [P1] Tap targets of 24–32px throughout
- **Pages:** all of them. **Screens:** [albums](mobile-audit/albums.jpg), [album](mobile-audit/album.jpg), [tracks](mobile-audit/tracks.jpg), [now-playing-queue](mobile-audit/now-playing-queue.jpg).
- **Where:** `components/ui/button.tsx:21-26` (`sm` 32px, `icon-sm` 32px), library tabs at `browse/parts.tsx:105` (32px tall), column header sort buttons in `tracks/tracks-table.tsx` (24×24), the seek bar at `player/player-bar.tsx:71` (`h-4`, a 16px hit height).
- **What (measured at 375):**
  - Every page's round tools are 32px: Search, Grid options, Filter, Sort and Columns.
  - The album page's Play, Shuffle, Columns and More are 32px.
  - The queue's Move and Remove buttons are 32px, each beside a 38px row.
  - The library tabs are 32px tall. The table sort and filter buttons are 24px.
  - Track title links are 20px tall. The inline "Settings" link in the read-only banner is 16px.
  - Most pass WCAG 2.5.8 (24px), but they miss the 44px Android and Material target that a thumb needs. Queue Remove next to drag Move is a mis-tap risk.
- **Fix:**
  - S4 for every `Button`.
  - Library tabs get `py-2.5` under `pointer-coarse`.
  - The seek input gets a 44px transparent hit area. Its track stays thick, as DESIGN.md 3 asks.
  - Queue rows go to 48px.

### F7 [P1] Tapping a track does not play it
- **Pages:** album, playlist, Tracks tab. **Screens:** [album-full](mobile-audit/album-full.jpg), [tracks](mobile-audit/tracks.jpg).
- **Where:** `tracks/local-tracks-table.tsx:194` (a tap sets the Info-panel track, which phones don't show; the title link opens the track page), `tracks/tracks-table.tsx:363-364` (a tap selects; double-click plays).
- **What:** on a phone, tapping a song on an album does nothing visible, or opens its detail page. Only the album's Play button starts playback, always from track 1. A double tap plays on the Tracks tab, but nothing shows that it does. Phones are mainly for listening (PRODUCT.md, Users).
- **Fix:** under `pointer-coarse`, or when the context panel is not shown, a tap on a row plays from that row (`playFrom`). The title stops being a link on phones; its track page moves into the item menu. A long-press still opens the item menu (F13).

### F8 [P1] Plan review can't be read on a phone
- **Page:** plan review (assistant proposals, organise, health fixes). **Screens:** [plan-review](mobile-audit/plan-review.jpg), [768-plan-review](mobile-audit/768-plan-review.jpg).
- **Where:** `plans/plan-review-dialog.tsx:183` (title `truncate`), `:258` and `:263` (item title and mono diff line `truncate`).
- **What:**
  - Each change's old and new path is cut to "path The Band/Mixed Feeli…", so you can't see where a file goes before you press Approve.
  - Reviewing before applying is the core safety promise (CLAUDE.md rule 4). DESIGN.md 3 promises "the same review flow" on the phone.
  - Reject and Approve stack in a ragged right column.
- **Fix:**
  - Under `md`, wrap the diff lines: `break-all whitespace-normal`, with the old value struck through above the new one.
  - Wrap the title to two lines.
  - Put Reject and Approve side by side in the sticky sheet footer from S1.

### F9 [P2] The chrome leaves little room for content
- **Pages:** all library pages. **Screens:** [banners-albums](mobile-audit/banners-albums.jpg) against [albums](mobile-audit/albums.jpg), [tracks](mobile-audit/tracks.jpg), [mixes](mobile-audit/mixes.jpg).
- **Where:**
  - `shell/app-shell.tsx:38` (`p-3`) and `index.css:523` (`page-head` `px-6`): 76px of the 375px width.
  - `browse/parts.tsx:85` (`HEAD`, which wraps the tabs and the toolbar onto two or three rows).
  - `shell/read-only-banner.tsx:36` (3 lines, 80px) and `shell/http-banner.tsx:13` (4 lines, 90px).
- **What:**
  - With both banners, Albums keeps 290px of the 812px for content. Without them it keeps 460px.
  - The header wraps its tools onto a second row, and a lone Filter button goes onto a third row on Tracks, Radio and Mixes.
- **Fix:**
  - S6 (shell `p-2`, `page-head` `px-4` under `md`).
  - Keep the tab strip and the round tools on one line on phones: tabs `flex-1 min-w-0` scrolling, tools `shrink-0`.
  - Shorten the banners to one line on phones ("Read-only · Settings", "Insecure connection · HTTPS"), with the full text in the Settings link or a tooltip. The insecure warning stays visible (CLAUDE.md rule 10).

### F10 [P2] The active library tab can be off-screen
- **Pages:** Playlists, Radio, Mixes, New Releases. **Screens:** [mixes](mobile-audit/mixes.jpg), [new-releases](mobile-audit/new-releases.jpg), [playlist](mobile-audit/playlist.jpg) (the filled tab is clipped at the right edge).
- **Where:** `browse/parts.tsx:97` (the scrolling `nav`).
- **What:** the strip scrolls but always opens at the start, so on four of the eight tabs no filled tab is visible. There is no fade or other sign that more tabs exist.
- **Fix:** on mount and on route change, call `scrollIntoView({ inline: 'center', block: 'nearest' })` on the active tab. Add a `mask-image` fade on the scrolling edge.

### F11 [P2] The bottom nav marks nothing on several pages
- **Pages:** New Releases, Now playing, Health, Tidy Values, Jobs, History, Import from MusicBee. **Screens:** [new-releases](mobile-audit/new-releases.jpg), [health](mobile-audit/health.jpg), [jobs](mobile-audit/jobs.jpg).
- **Where:** `shell/mobile-nav.tsx:12` (`LIBRARY` lacks `/new-releases` and `/`), `:62-66`.
- **Fix:** add `/new-releases`. Settings matches the pages Settings opens (`/jobs`, `/history`, `/health`, `/tidy`, `/import`, and `/downloads` on the web). Now playing marks Library, or no tab on purpose; pick one and write it into DESIGN.md 3.

### F12 [P2] The Tracks tab is the desktop table
- **Page:** Tracks. **Screens:** [tracks](mobile-audit/tracks.jpg), [768-tracks](mobile-audit/768-tracks.jpg).
- **Where:** `tracks/tracks-table.tsx` (columns from the user's desktop column set).
- **What:** 10 columns scroll sideways inside the panel, and the Title column alone is 250px. The album page already shows only #, Title and Time on phones (DESIGN.md 2), but the Tracks tab doesn't.
- **Fix:** below `md`, show a fixed phone row instead of the columns: title (bold) over "artist · album" (muted), then the time and a (…) button. The rows are 56px, still virtualised, and the desktop column settings are left as they are. Sort and filter stay in the toolbar sheets (S2).

### F13 [P2] On phones the item menus are reachable only by long-press
- **Pages:** Albums, Artists, Labels, the album and playlist tracklists. **Screens:** [albums](mobile-audit/albums.jpg), [playlist](mobile-audit/playlist.jpg).
- **Where:** `browse/cover-grid.tsx:303` (the (…) button only where `more` is passed: Mixes and Feed), `playlists/playlist-page.tsx:134` (the empty state says "right-click").
- **What:**
  - A long-press does open the menu. This was checked with synthesized touch pointer events; Radix ContextMenu waits about 700ms.
  - Nothing tells you it is there. DESIGN.md 2 promises a (…) button on every item.
- **Fix:**
  - Pass `more` to every cover grid. Its `[@media(hover:none)]:opacity-100` already shows it on phones.
  - Give track rows a trailing (…) on phones (F12).
  - Change the copy for touch: "long-press, or tap ⋯".

### F14 [P2] You can't select several items on a touch screen
- **Pages:** Tracks, album and playlist tracklists. **Screens:** [tracks-multiselect](mobile-audit/tracks-multiselect.jpg). A Shift-tap has no effect on a phone.
- **Where:** `tracks/tracks-table.tsx:363` and `local-tracks-table.tsx:194` (selection needs Ctrl, Cmd or Shift; DESIGN.md 2 "Selecting several items").
- **What:** on a phone, batch edit, organise and convert only work for one item or the Tracks "Change" menu.
- **Fix (owner's call):** either a "Select" item in the long-press menu that turns on tick boxes with a selection bar, or a note in DESIGN.md 3 that multi-select is for desktop only.

### F15 [P2] Safe areas, edge-to-edge and the keyboard (needs a check on the device)
- **Where:** `web/index.html:6`, `shell/app-shell.tsx:38`, `components/ui/sheet.tsx:25`, and `apps/android/android/variables.gradle:4`.
- **What:**
  - `index.html:6` is `width=device-width, initial-scale=1.0`, with no `viewport-fit=cover` and no `interactive-widget`.
  - `sheet.tsx:25` is the only use of `env(safe-area-inset-*)`.
  - The app targets SDK 36, so Android 15+ draws it edge to edge.
  - Without `viewport-fit=cover`, `env()` insets are 0. Unless Capacitor 8's system-bars handling pads the WebView, the KRILL top bar can sit under the status bar and the bottom nav under the gesture bar.
  - Chrome's default is `resizes-visual`, so a bottom sheet with an input (the Assistant's message box, tag editor fields) can be covered by the keyboard.
- **Fix:**
  - Set `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">`.
  - Pad the shell with `max(0.5rem, env(safe-area-inset-*))`.
  - Size sheets by `dvh`, which they already do.
  - Check on the Android app and in Chrome on the phone over the tailnet.

### F16 [P2] Settings areas open in a floating card
- **Pages:** the six Settings areas. **Screens:** [settings-appearance](mobile-audit/settings-appearance.jpg), [settings-file-management](mobile-audit/settings-file-management.jpg), [settings-library](mobile-audit/settings-library.jpg).
- **Where:** `settings/section.tsx:145`.
- **What:** each area is a long page shown in a 343×690 centred dialog, with both Back and ×. The bottom nav's Settings tab is still visible but dimmed behind it.
- **Fix:** comes with S1, as a sheet at full height (`h-[100dvh]` less the top inset), with Back only.

### F17 [P2] Search results cut the title as short as the artist
- **Page:** search (the Search button / Ctrl K). **Screen:** [search](mobile-audit/search.jpg) ("Feedba… Gamma Delay; Delta Rever…", "Questions? Answe…").
- **Where:** `shell/command-menu.tsx:173-174`, `:188-189`, `:203`.
- **Fix:** let the title keep its width (`shrink-0 max-w-[65%]`, artist `min-w-0`), or stack the artist under the title under `sm`.

### F18 [P2] Opening a dialog brings up the keyboard
- **Pages:** the tag editor and Organise. **Screens:** [track-tag-editor](mobile-audit/track-tag-editor.jpg) (Title is focused and selected), [organise-review](mobile-audit/organise-review.jpg) (the pattern is selected).
- **Where:** Radix Dialog's default open auto-focus, in `components/ui/dialog.tsx:21`.
- **What:** on a phone, focusing an input opens the keyboard over half the sheet before you have read it.
- **Fix:** in S1, on coarse pointers `onOpenAutoFocus={(e) => { e.preventDefault(); content.focus() }}`.

### F19 [P2] The album page's tool buttons are small and spread over two rows
- **Page:** album. **Screens:** [album](mobile-audit/album.jpg), [album-full](mobile-audit/album-full.jpg).
- **Where:** `browse/album-page.tsx` (the button row under the cover, `size="sm"`).
- **What:** Play and Shuffle are 32px pills next to 32px Columns and More. On a phone the Play button should be the primary pill that DESIGN.md 3 describes.
- **Fix:** under `md`, use Play and Shuffle at default (40px) or `pill` size, and move Columns into More. Columns means little when the phone shows a fixed column set.

### F20 [P3] Health and Tidy Values show the library tabs
- **Pages:** Health, Tidy Values. **Screens:** [health](mobile-audit/health.jpg), [tidy](mobile-audit/tidy.jpg).
- **Where:** `plans/health-page.tsx:43`, `tidy/tidy-page.tsx:113` (`BrowseHeader`).
- **What:** DESIGN.md 2 puts these under Settings ("KRILL · Health"). The library tabs take a row on the phone, with no tab active. The health finding rows are also cut ("“Mixed Feelings” by Band, Th…").
- **Fix:** use `PageHeader`, and wrap the finding text to two lines.

### F21 [P3] The Jobs and Storage rows wrap unevenly
- **Page:** Jobs. **Screen:** [jobs-full](mobile-audit/jobs-full.jpg).
- **What:** the job timestamps wrap onto two lines, and "1.5 MB in 37 tracks" wraps inside a 110px column.
- **Fix:** under `sm`, stack the label over the value, and use a short date ("12 Dec, 13:42").

### F22 [P3] 768px tablets get the phone shell
- **Screens:** [768-albums](mobile-audit/768-albums.jpg), [768-tracks](mobile-audit/768-tracks.jpg), [768-now-playing](mobile-audit/768-now-playing.jpg).
- **What:** the bottom nav and mini player reach `lg` (1024px). The layout works: a 4-column grid, the full table, and now playing centred.
- **Fix:** none. When S1 and S2 switch at `md`, a tablet gets centred dialogs and anchored popovers, and that is fine.

---

## Patterns and systemic issues
- **Desktop interaction models reach the phone unchanged:** hover submenus, anchored popovers, centred dialogs, click to inspect, double-click to play, and Ctrl/Shift to select (F3, F4, F5, F7, F14). One responsive pass over five shared components (S1–S4 and the table rows) fixes most of the list.
- **A grid track sizes itself to its content.** A single-column `grid` with `truncate` text or inputs inside grows past its parent (F1, F5). The house rule should be `grid-cols-[minmax(0,1fr)]`, or `min-w-0` on the child.
- **32px is the working size, 44px is the phone minimum.** The Controls rule (40px default, 32px sm) is right for desktop panels. Phones need the hit area, not a bigger look (S4).

## Positive findings
- No page scrolls sideways at any of the three widths; the overflow is contained in panels.
- The Queue, Lyrics, Equalizer and Assistant sheets follow DESIGN.md 3 well: handle, title, close button, 85dvh, and the safe-area bottom pad ([now-playing-queue](mobile-audit/now-playing-queue.jpg), [equalizer](mobile-audit/equalizer.jpg), [assistant](mobile-audit/assistant.jpg)). They are the model for S1 and S2.
- Connect, Login and Setup match DESIGN.md 3 ([connect](mobile-audit/connect.jpg), [login](mobile-audit/login.jpg), [setup](mobile-audit/setup.jpg)): a mixed-weight heading, the server field first, and a full-width accent pill.
- The bottom nav targets are 52px tall and a third of the width each. The mini player is clear, and its play button is 44px.
- Long-press opens the shared item menu on tracks and covers through Radix ContextMenu, so S3 only changes how it is shown.

## Recommended actions (Phase 2 order)
1. **[P1] `/impeccable adapt` phone shell (owner layout):** S6 / O1–O5, then O6 grid options and the O7 no-sideways-scroll check.
2. **[P1] `/impeccable adapt` shared components:** S5 (grid rule, `Input` `min-w-0`), S4 (Button hit area), S1 (Dialog to sheet, sticky footer, no auto-focus on touch), S2 (Popover to sheet), S3 (item menu drill-down sheet).
3. **[P1] `/impeccable adapt` per page:**
   - now playing fits one screen (F1)
   - tap to play (F7)
   - readable plan review (F8)
   - phone track rows (F12)
   - album page buttons (F19)
4. **[P2] `/impeccable layout`:** shorter banners (F9), search result widths (F17), Settings at full height (F16).
5. **[P2] owner decision:** multi-select on touch (F14). Device check for safe areas and the keyboard (F15).
6. **[P3] `/impeccable polish`:** F20 and F21.
7. **O8:** rerun the capture script and `/impeccable audit` on the finished phone view, and add the result to this file.

Each fixed page gets phone Playwright coverage with axe, in `web/e2e/app-mobile.spec.ts` at 390×844 or a phone project in `playwright.config.ts`.

---

## Phase 2 result (2026-12-11)

Branch `claude/awesome-hellman-841102`. The owner approved the audit ("Approve, start fixes"); the three open questions were not answered, so these defaults were taken:
- **O6 counts are phones only.** Desktop keeps its size and spacing sliders.
- **Rectangular actions go at the left of row two.** Tracks' Change becomes a round icon on phones.
- **Multi-select stays desktop-only (F14).** It is noted in DESIGN.md 3.

**What changed**

| Item | Status | Where |
|---|---|---|
| O1 tabs in the bottom nav | Done. Library tabs the user shows, icon over a short label, More for any that do not fit | `shell/mobile-nav.tsx` |
| O2 top row | Done. KRILL, Search, Assistant, Menu; sign-out and Downloads moved into Menu | `shell/mobile-nav.tsx`, `shell/app-menu.tsx` |
| O3 row two | Done. The page's round tools, right-aligned; Settings areas show their title; empty on pages without tools | `browse/parts.tsx`, `shell/page-toolbar.tsx` |
| O4 no main panel | Done. The document scrolls; content passes behind the sticky rows and the bottom block | `App.tsx`, `shell/app-shell.tsx` |
| O5 mini player in the bottom block | Done. Only while something plays, never on now playing | `shell/mobile-nav.tsx`, `player/mini-player.tsx` |
| O6 grid options as counts | Done (phones). Columns 1–4, spacing 0–24px | `browse/cover-grid.tsx`, `browse/view-controls.tsx` |
| O7 no sideways scroll | Done, and checked by e2e on eight pages and in an open dialog | `e2e/app-mobile.spec.ts` |
| F1 now playing | Fits one screen: cover sized by height, Queue, Lyrics and Equalizer on one row | `player/now-playing-page.tsx` |
| F2 / S5 grids | Fixed. `grid-cols-1` on every single-column grid and form | dialogs, now playing |
| F3, F4, S2, S3 menus and popovers | Bottom sheets under 768px; 48px rows; a parent opens a second sheet | `components/ui/menu.tsx`, `popover.tsx`, `phone-sheet.ts`, `index.css` |
| F5, S1, F16, F18 dialogs | Bottom sheets under 768px with a grab handle; no field focus on touch; Settings areas at full height | `components/ui/dialog.tsx`, `settings/section.tsx` |
| F6, S4 tap targets | 44px hit area on touch screens through `::after` | `components/ui/button.tsx` |
| F7 tap to play | Done on Tracks, album and folder lists | `tracks/tracks-table.tsx`, `tracks/local-tracks-table.tsx` |
| F8 plan review | Each change wraps, one field per line; the title wraps | `plans/plan-review-dialog.tsx` |
| F9 chrome height | Banners are one line each on phones | `shell/http-banner.tsx`, `shell/read-only-banner.tsx` |
| F10, F11 active tab | Fixed by O1 | |
| F12 Tracks rows | Title over artist · album, time at the right, 56px | `tracks/tracks-table.tsx` |
| F13 (…) on covers | Albums and Artists covers now have their More button | `browse/cover-grid.tsx`, `browse/artists-page.tsx` |
| F15 keyboard | `interactive-widget=resizes-content`. `viewport-fit=cover` is left out until the top bar pads the status bar; needs the device check | `index.html` |
| F17 search widths | Titles get up to 65% of the row | `shell/command-menu.tsx` |
| F19 album buttons | Play and Shuffle at 40px; Columns hidden under 640px, where it has nothing to choose | `player/play-all.tsx`, `tracks/columns.tsx` |
| F20 Health, Tidy tabs | Fixed by O1 (the tab strip is gone on phones) | |
| F14 multi-select on touch | Not done: desktop-only by default (above) | |
| F21 Jobs and Storage rows, F22 tablets | Not done | |

**Found while fixing, not fixed:** with a Radix dropdown or context menu open, axe reports `aria-hidden-focus` on the app root at every screen size. Radix hides the app around the toasts' live region, which sits inside `#root`. The phone e2e checks axe on the open dialog instead. Open dialogs do not trigger it; why menus do is not yet known.

### O8: audit of the finished phone view

The capture script was run again on the finished branch: 55 states at 375×812, 390×844 and 768×1024, with the banners hidden. The results are compared with the first run below.

| Measure | Before | After |
|---|---|---|
| Pages wider than the screen | 0 of 206 | 0 of 165 |
| Shots with controls cut at the edge | 9 | 2 (Health finding links, clipped by their own ellipsis) |
| Shots with something scrolling sideways | 79 | 3 (the Recent scans table, which O7 allows, and Edit Album once) |
| Boxes under 44px | 4016 | 2228 |

- **Boxes under 44px** measures the visible box. Buttons now have a 44px hit area on touch screens that the box does not show, so the real figure is lower.
- **Fewer states** were captured: four Tracks states timed out. They opened the column menu and header filters, which phones no longer show.

The screenshots are `docs/mobile-audit/after-*.jpg`, at 375 unless the name says 768.

| # | Dimension | Before | After | Key finding |
|---|-----------|-------|-------|-------------|
| 1 | Accessibility | 3 | 3 | Targets fixed and phone axe checks pass. Three things remain: the open-menu `aria-hidden-focus` report, 63 shots with inputs under 16px (iOS zooms into them), and finding text cut by an ellipsis. |
| 2 | Performance | 4 | 4 | The document scrolls. Track rows stay virtualised. |
| 3 | Theming | 4 | 4 | Phones use the surface colour as the page background, so muted text passes contrast in light mode. |
| 4 | Responsive design | 1 | 4 | Nothing scrolls sideways outside tables. Now playing fits one screen, and grids use the columns the user picks. Every dialog, popover and menu is a bottom sheet. |
| 5 | Implementation integrity | 3 | 4 | The changes are shared components first (`dialog`, `menu`, `popover`, `button`, `phone-sheet.ts`, `lib/phone.ts`), with few per-page changes. |
| **Total** | | **15/20** | **19/20** | **Excellent: the phone view is its own layout** |

**Still open:**
- Device check for safe areas and the keyboard (F15). `viewport-fit=cover` needs the top bar to pad the status bar first.
- Inputs at 16px on touch screens, so iOS does not zoom into them.
- Multi-select on touch (F14). It is desktop-only for now.
- Jobs and Storage rows (F21), and a tablet layout between 768 and 1024 (F22).
- The `aria-hidden-focus` report when a menu is open.
- `player.spec` "now playing view" failed its contrast check once in a full run, then passed 8 of 8 when repeated. The tab colour transition is the likely cause.

## Pass 3: consistency, usability and the Android app (2026-12-13)

Branch `claude/library-cleanup-mobile-audit-b3e754`, after the Labels, Playlists, Mixes and Radio grid work.
Method: `/ui-ux-pro-max` (its mobile pre-delivery checklist), rendered at 375×812 in the built-in browser on the e2e
test server, with a script that measured every library tab, Settings, Health, Tidy Values, Jobs, History, Now playing
and Downloads for: sideways overflow, controls past the edge, hit areas under 44px (counting the `::after` hit area),
inputs under 16px and text under 12px. The Android project was read against Capacitor 8.5 and target SDK 36, and a
debug APK was built (`assembleDebug testDebugUnitTest`, passing).

**Consistency: holds.** Every library tab puts its row-two buttons in DESIGN.md 2's order (sort, filter, grid,
search, then the page's own), the rectangular actions at the left, and the bottom nav marks the tab. No page
scrolls sideways. Settings areas open as full-height sheets; dialogs, menus and popovers are bottom sheets.

| # | Finding | Severity | Status |
|---|---|---|---|
| A1 | **No Android Back handling.** Nothing listened for Back, so the button or gesture closed the app from any page and could not close an open sheet. | P1 | Fixed: `MainActivity.kt` asks `window.krillBack` (`lib/back.ts`): close the top sheet or menu, else go back a page, else move Krill to the background (playback continues). |
| A2 | **Status bar strip.** Target SDK 36 is always edge to edge. Without `viewport-fit=cover` Capacitor pads the web view, and the strip behind the status bar takes the Android theme's colour (white on a light phone with Krill dark), with icons that may not contrast. | P1 | Fixed: `viewport-fit=cover`; the page pads by `env(safe-area-inset-*)` (`--safe-top`), a fixed strip in the page colour sits behind the status bar, the sticky rows sit under it; `applyTheme` sets the bar icon style through `SystemBars`. Was F15. |
| A3 | Artists and Labels showed "Find pictures" as a 32px rectangle on row two, while Tracks' Change and Playlists' Import M3U are round icons on phones. | P2 | Fixed: round 40px icon on phones, text from `lg`. |
| A4 | `Segmented` items (Radio Cards/Map, Jobs filter, Grid options counts) had 32px hit areas on touch screens. | P2 | Fixed in the component: the 44px `::after` hit area `Button` has. |
| A5 | The read-only banner's Settings link was a 16px target on every page. | P2 | Fixed: 44px hit area on touch screens. |
| A6 | Health finding links are clipped by their own ellipsis at 375px. | P3 | Fixed: under md they wrap instead of truncating. |
| A7 | Tidy Values' field select is 13px (iOS would zoom into it; Android does not). | P3 | Fixed: 16px and 40px tall under md. |
| A8 | Now playing's seek slider is a 16px box. | P3 | Fixed: the input is 44px tall; the 16px track is drawn behind it. |

**Before a release APK:** a device run of the Android app's own checklist (two lines were added for edge to edge
and Back), a signing key (Release workflow or `KRILL_KEYSTORE*` locally), and `python scripts/release.py bump`.
