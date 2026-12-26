# Krill M3: Library UI — Task List

Goal: the full desktop and web library experience in Krill's visual style, with fast server-side filtering and sorting on large libraries.

Prerequisites: M2 complete. Read `docs/DESIGN.md` in full before starting.

## T3.1 Design tokens and theming
- Tailwind and shadcn/ui CSS variables for dark and light modes (DESIGN.md section 1).
- Outline, hard shadow and press-effect styles applied to shadcn base variants.
- Self-hosted fonts: Space Grotesk, Inter, JetBrains Mono.
- Accent system: presets (including mode-only presets), custom colour per mode, automatic accent foreground, contrast warning, dark/light/system mode; stored in user settings on the server.

**Acceptance:** Switching mode and accent updates the whole app instantly; settings persist across browsers; contrast warning appears for poor custom colours.

## T3.2 Style guide page (owner approval gate)
- `/styleguide` page (admin only) showing every component, both modes, several accents, the track table, an album card, dialogs and the player bar.
- **Stop here for owner approval before building the remaining screens.**

**Acceptance:** Owner approves the look, or changes are made until approved.

## T3.3 App shell
- Nav rail, toolbar (Select, Search, Sort), view tabs, resizable and collapsible context panel, player bar placeholder (DESIGN.md section 2).
- Responsive layout for narrow browser windows and phones.

**Acceptance:** Layout matches DESIGN.md at desktop and phone widths; keyboard navigable.

## T3.4 Query engine
- Server-side filter language: fields (core columns and any JSONB tag), operators (equals, contains, starts with, range, empty, not empty, in list), AND/OR groups.
- Multi-column sort, keyset pagination, full-text search.
- Indexes to keep common queries fast; synthetic 100,000-row dataset (database rows only) for performance tests.

**Acceptance:** Common filters and sorts return the first page in under 300 ms on the 100,000-row dataset; results recorded in `docs/perf.md`.

## T3.5 Tracks view
- Virtualised table (TanStack Table + Virtual), column chooser, reorder and resize columns, multi-column sort, monospace technical columns.
- Select mode with shift and ctrl selection; right-click context menu (edit tags, add to playlist placeholder, show in folder, play placeholder).

**Acceptance:** Smooth scrolling through 100,000 rows; column layout saved per user.

## T3.6 Other views
- Home (recently added, recently played placeholder, health summary placeholder), Recents, Albums (grid with count badges), Artists, Folders (tree), Playlists placeholder.

**Acceptance:** All views page correctly and match the design.

## T3.7 Saved filters
- Filter builder UI; save, rename, delete, and load filters.

**Acceptance:** Saved filters restore exactly; stored per user.

## T3.8 Context panel Info tab
- Artwork, file details, rating, loved, quick tag editing using M2; full editor in a dialog.

**Acceptance:** Edits from the panel go through the safe writer and appear in history.

## T3.9 Command menu
- Ctrl+K: search tracks, albums, artists, saved filters and settings; jump to results.

**Acceptance:** Keyboard-only navigation works end to end.

## T3.10 Accessibility
- Automated axe checks in Playwright for main screens in both modes; keyboard navigation and focus rings everywhere.

**Acceptance:** No serious axe violations; Playwright suite passes.

## Out of scope
Batch edits, organiser, playlists, playback.
