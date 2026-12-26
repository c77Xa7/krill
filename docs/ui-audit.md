# UI consistency audit (web/src)

Date: 2026-12-10. Commit audited: `3f5e1eb` (the "Controls" pass on `claude/album-management-features-4bfb7a`).
Method: `/impeccable audit`, source-level. Judged against `docs/DESIGN.md` 1.4, 2 ("Controls", "Item menus"), 5 and 6.
Not done: no rendered check (this worktree has no `node_modules` and no API running). One finding (F1) was
checked against the installed Tailwind 4.3.5 source instead of the browser. No code was changed.

## Audit health score

| # | Dimension | Score | Key finding |
|---|-----------|-------|-------------|
| 1 | Accessibility | 2 | Every shared `Button` has no visible keyboard focus (F1); six hand-made radio groups lack arrow keys (F2) |
| 2 | Performance | 4 | Nothing found in scope |
| 3 | Theming | 3 | Tokens used throughout; five ad-hoc outline opacities and an untokenised 13px text size |
| 4 | Responsive | 3 | 24px and 28px icon buttons in Grid options and Settings (F5) |
| 5 | Implementation integrity | 2 | Shared components exist but are bypassed: `Input` has no `sm`, segmented controls built six ways |
| **Total** | | **14/20** | **Good: the system is right, the edges drift** |

**Verdict: pass with drift.** The `Button`/`Select`/`Input`/`Badge`/menu set is coherent and matches DESIGN.md.
The drift is in places that never got a shared component (segmented controls, small inputs, textareas,
the transcode badge, focus styling) and in one-off `className` overrides of the shared ones.

Counts: P0 0 · P1 2 · P2 8 · P3 5.

---

## Findings, most important first

### F1 [P1] `Button` has no visible keyboard focus ring
- **Where:** `web/src/components/ui/button.tsx:8` (base class has `outline-none`, no `focus-visible:` replacement).
- **What:** `index.css:181` sets the app focus ring in `@layer base` (`:focus-visible { outline: 3px solid accent; outline-offset: 2px }`).
  Tailwind 4's `outline-none` is `outline-style: none` in `@layer utilities`, which beats `@layer base`
  regardless of specificity (confirmed in `tailwindcss@4.3.5/dist`). So all ~240 `<Button>` instances
  (every header tool, toolbar, dialog footer, the selection bar) show no focus indicator when tabbed to.
  `Input`, `Select` and `Badge` re-add `focus-visible:outline-3 …` and are fine.
- **Standard:** WCAG 2.4.7 Focus Visible (AA); DESIGN.md 6 ("visible focus rings (3px, accent coloured, offset)").
- **Fix:** in `buttonVariants` base, replace `outline-none` with
  `focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring` (the exact string
  `Input`/`Select` use), or just delete `outline-none` and let the global rule apply.
  Add one Playwright check that a focused `[data-slot=button]` has a non-`none` `outline-style`.

### F2 [P1] Focus ring drawn four different ways
- **Where:** 27 raw controls use `focus-visible:outline-none` plus a box-shadow ring:
  `ring-2` (12, e.g. `ui/dialog.tsx:30`, `ui/sheet.tsx:34`, `browse/parts.tsx:21`, `settings/section.tsx:53`,
  `player/queue-panel.tsx:135,142`, `playlists/add-dialog.tsx:84`, `tags/rating.tsx:38,70`) and
  `ring-3` (15, e.g. `player/player-bar.tsx:90`, `radio/radio-bar.tsx:49,58`, `plans/plans-page.tsx:60`,
  `shell/mobile-nav.tsx:80`, `assistant/assistant-panel.tsx:209`, `pictures/picture.tsx:244`).
  `labels/labels-page.tsx:70` puts `outline-none` on the card link and a `ring-3` on the picture inside.
- **What:** spec is 3px outline with a 2px offset. `ring-2` is 2px with no offset; `ring-3` has no offset, so on
  accent-filled controls (play buttons, active tabs) the accent ring sits flush on accent fill and disappears.
- **Fix:** delete `focus-visible:ring-* focus-visible:ring-ring focus-visible:outline-none` from all 27 and let
  the global `:focus-visible` rule draw it. Keep a ring only where an outline would be clipped
  (`overflow-hidden` parents), and then use `ring-3 ring-offset-2 ring-offset-surface`.

### F3 [P2] Segmented controls / pill tabs built six different ways
DESIGN.md 1.3/1.4: active tab = accent, chips and tabs are pills. Current implementations:

| File:line | Height / padding | Text | Active fill | Shape |
|---|---|---|---|---|
| `browse/parts.tsx:79` (library tabs, the reference) | `px-3 py-1` + border-2 ≈ 32px | 13px | accent, outlined | pill |
| `radio/vocab-section.tsx:50` | same as library tabs | 13px | accent | pill |
| `shell/context-panel.tsx:163` | `px-2.5 py-1` | 13px (parent) | accent | pill |
| `admin/jobs-page.tsx:110` | `h-8 px-3` | 14px | accent | **`rounded-md`** |
| `shell/mode-switch.tsx:29` | `h-8` | – | **foreground** | pill |
| `browse/view-controls.tsx:185` (`Segments`) | `px-2.5 py-0.5` ≈ 22px | **12px** | **foreground** | pill |
| `radio/station-dialog.tsx:132` | `px-3 py-0.5` | 13px | **foreground** | pill |

- **Also:** all six `role="radiogroup"`/`tablist` wrappers put every option in the tab order with no
  arrow-key handling (only `context-panel.tsx` has any), which is not how ARIA radio groups/tabs behave.
- **Fix:** add `web/src/components/ui/segmented.tsx` (`Segmented` for radio groups, reused by a `PillTabs`
  for tablists) with one look: 32px tall, `px-3`, 13px, `border-2`, active = `border-outline bg-primary
  text-primary-foreground font-semibold`, inactive = `border-transparent text-muted-foreground`; roving
  `tabIndex` and Left/Right/Home/End. Replace all seven sites; the jobs filter becomes pill, the three
  foreground-filled ones become accent. `NavLink` tabs in `parts.tsx` can share the class string.

### F4 [P2] `Input` has no `sm` size, so 17 call sites hand-set `h-8` or off-scale `h-9`
- **`h-8` (intended sm):** `labels/labels-page.tsx:44`, `tracks/tracks-page.tsx:159`, `radio/collection.tsx:54`,
  `radio/vocab-section.tsx:148`, `settings/settings-page.tsx:224`, `tidy/tidy-page.tsx:260`,
  `tracks/column-filter.tsx:270,393`, `plans/plan-review-dialog.tsx:454`.
  These keep `Input`'s `text-[15px]`, so a 32px search box beside 32px `sm` buttons (12.8px text) and
  `sm` selects (13px) has visibly larger text and a 12px left pad vs 8px.
- **`h-9` (36px, not on the scale):** `tracks/filter-builder.tsx:221,254,269,285` (same row as default
  40px `Select`s at `:212,230,243` — the row's controls are two different heights),
  `plans/plan-dialogs.tsx:688`, `plans/match-form.tsx:97`, `shell/context-panel.tsx:364`, `player/equalizer.tsx:227`.
- **Fix:** give `Input` the same `size` prop as `Select` (`default: h-10 px-3 text-sm`,
  `sm: h-8 px-2 text-[13px]`) and drop the fixed `text-[15px]` (or keep 15px only below `lg`, matching body).
  Replace `h-8` with `size="sm"`. For `h-9`: filter-builder → default (matches its selects); the dense
  tag grids (`plan-dialogs`, `match-form`, `context-panel` Info tags, equalizer preset name) → `size="sm"`.

### F5 [P2] Icon buttons shrunk below the 32px scale
- **Where:** `browse/view-controls.tsx:275,285` (`size-6`, move up/down), `:305,315` (`size-7`, bold/italic),
  `:332` (`h-7 px-2 text-[12px]`, "Same line"), `:367` (colour input `h-7 w-9`),
  `settings/settings-page.tsx:917` (`size-6`, Field names info), `player/queue-panel.tsx:135` (drag handle
  `size-7`) vs `playlists/playlist-page.tsx:303` (same handle, `size-8`).
- **What:** 24px and 28px targets inside the Grid options list. 24px just meets WCAG 2.5.8 only by spacing;
  the up/down pair sits in a `gap-1` row. The two drag handles are the same control at two sizes.
- **Fix:** use `size="icon-sm"` unmodified (32px) everywhere; the "Same line" toggle becomes plain
  `size="sm"`; colour input `h-8 w-10` to match `appearance-section.tsx:96` (which should itself go from
  `h-9 w-12` to `h-8`/`h-10`). Make both drag handles a `Button variant="ghost" size="icon-sm"` with
  `cursor-grab touch-none`.

### F6 [P2] Hand-rolled buttons that duplicate `Button` variants
- `radio/radio-bar.tsx:45` "Try again": `size-10 rounded-full hover:bg-accent` = `Button variant="ghost" size="icon"`.
- `radio/radio-bar.tsx:54` and `player/player-bar.tsx:84`: the accent play/stop button is copied (same class
  string, `size-12`/`size-16`). Add `play: 'size-12 rounded-full'` and `'play-lg': 'size-16 rounded-full'`
  sizes to `buttonVariants` (default variant already gives accent + press) and use it in both.
- `tags/rating.tsx:65` Love toggle: `h-9 rounded-full … text-[13px]`, no press shadow. Use
  `Button variant="outline" size="sm" className="rounded-full"` (32px) or default (40px) to sit on the scale.
- `auth/form-field.tsx:34` show-password: fine as an inset adornment, keep.
- `player/player-bar.tsx:109,119,130,140,160,207`, `player/mini-player.tsx:57`, `player/equalizer.tsx:145`:
  redundant `rounded-full` on `icon`/`icon-sm` sizes, which are already round. Delete for clarity.

### F7 [P2] Dialog and sheet close buttons are outside the system
- **Where:** `components/ui/dialog.tsx:30`, `components/ui/sheet.tsx:34`.
- **What:** bare 32px circles with `ring-2` focus and no outline, while every other icon control is a
  `Button`. The X in dialogs is the only control on the panel with no border and no hover parity.
- **Fix:** `<DialogPrimitive.Close asChild><Button variant="ghost" size="icon-sm" aria-label="Close">`.

### F8 [P2] Three type sizes for controls and labels that should be one
- `Button` `sm` uses `text-[0.8rem]` (12.8px, `button.tsx:20`); `Select` `sm` 13px (`select.tsx:7`);
  `Input` 15px at every size (`input.tsx:10`); `Select` default 14px; library tabs 13px.
- Labels: 59 raw `<label … text-[13px]>`, 24 raw `<label … text-sm>` (14px) and 13 `<Label>` (14px,
  `leading-none`). Field labels in the same dialog can differ (e.g. `match-form.tsx` 13px vs Settings `Label` 14px).
- `text-[13px]` appears 195 times, `text-[12px]` 67, `text-[11px]` 21, `text-[10px]` 5: a de facto scale
  with no tokens.
- **Fix:** add `--text-meta: 13px` and `--text-micro: 11px` in `@theme` (`index.css:75`) → `text-meta`,
  `text-micro`. Set `Button` `sm`, `Select` `sm`, `Input` `sm` to `text-meta`. Pick one form label style
  (recommend `text-meta font-medium`, i.e. update `ui/label.tsx` to it) and use `<Label>` in new code.
  Retire `text-[10px]` (`equalizer.tsx:56,83`, `radio-bar.tsx:27`, `view-controls.tsx:71`,
  `tracks-page.tsx:182`): 10px fails the readable-size floor for anything but decoration.

### F9 [P2] Transcode / source badge is not a `Badge`
- **Where:** `player/player-bar.tsx:186-198` (`SourceBadge`): raw `<span>`, `py-0.5 text-[11px]`, accent
  border when transcoded. `styleguide/styleguide-page.tsx:137,238` shows it as
  `<Badge variant="outline" className="border-2 border-primary font-mono">` (24px, 12px).
- Other raw badges: `tidy/tidy-page.tsx:231` ("Similar"), `radio/collection.tsx:141` (genre),
  `radio/radio-bar.tsx:27` ("Live", 10px), `admin/jobs-page.tsx:139` (status, `rounded-sm`, not pill),
  `shell/context-panel.tsx:172` (count).
- **Fix:** `SourceBadge` → `<Badge variant="outline" className={cn('font-mono', transcoded && 'border-primary')}>`.
  Add a `warning` variant to `Badge` for the Assistant count. Move the others to `Badge`; the jobs status
  chip becomes a pill. Drop the now-redundant `border-2` in the style guide.

### F10 [P2] Dialog sizes chosen per call site
- **Where:** `max-h-[85dvh]` (default, `ui/dialog.tsx:24`), `max-h-[90dvh]` (`pictures/picture.tsx:185`,
  `plans/find-tags-dialog.tsx:103`, `radio/mix-dialog.tsx:43`, `radio/station-dialog.tsx:79`),
  `max-h-[95dvh]` (`plans/plan-dialogs.tsx:57`), `h-[85dvh]` (`plans/plan-review-dialog.tsx:166`);
  widths `max-w-lg/xl/2xl/3xl/5xl`; `overflow-y-auto` added on some and not others.
- **Fix:** give `DialogContent` a `size` prop (`sm` = `max-w-lg`, `md` = `max-w-2xl`, `lg` = `max-w-3xl`,
  `xl` = `max-w-5xl h-[85dvh]`), one `max-h-[90dvh]`, and `overflow-y-auto` in the base. Map existing call sites.

### F11 [P3] Textareas styled four ways
- `assistant/assistant-panel.tsx:209` (`px-2.5 py-1.5 text-sm`, ring focus), `plans/find-tags-dialog.tsx:159`
  (`bg-surface`, 12px mono, no focus style), `radio/mix-dialog.tsx:161` and `radio/station-dialog.tsx:355`
  (`text-[14px]`). All `rounded-md` (= 8px, fine).
- **Fix:** `components/ui/textarea.tsx` with `Input`'s classes minus `h-10`, plus `px-3 py-2`.

### F12 [P3] Cards: no hard shadow, two focus styles
- `settings/section.tsx:53` (`CARD`, ring-2) and `plans/plans-page.tsx:60` (ring-3) are clickable raised
  cards with no shadow or press; DESIGN.md 1.4 gives cards `4px 4px 0`. Cover/label art does have `shadow-hard`.
- **Fix:** add `press` to `CARD` and the plans row (they are buttons), drop their ring classes (F2).

### F13 [P3] Toolbar rows nearly identical but not shared
- `px-6 py-3 gap-2 border-b-2` in `tracks/tracks-page.tsx:151`, `plans/plans-page.tsx:30`,
  `plans/health-page.tsx:47`, `playlists/playlist-page.tsx:97`, `playlists/playlists-page.tsx:38`;
  `radio/collection.tsx:51` uses `page-head` instead of `px-6` (so only it clears the details-panel tab);
  `plans/selection-bar.tsx:33` uses `py-2` and `bg-surface-raised`.
- **Fix:** `@utility toolbar` in `index.css` (`flex flex-wrap items-center gap-2 border-b-2 border-outline
  page-head py-3`) and use it in all seven; the selection bar keeps its raised fill as a modifier.

### F14 [P3] Selection bar wording/order differs from the item menu
- `plans/selection-bar.tsx:7-13`: Edit tags, Organise, **Cover art**, Convert, Delete.
  DESIGN.md 2 / `shell/item-actions.tsx:61-66`: Edit tags, **Edit image**, Search, Organise, Convert, Delete.
- **Fix:** reorder to Edit tags, Cover art, Organise, Convert, Delete (Search has no multi-item meaning), so
  muscle memory carries between the menu and the bar.

### F15 [P3] `Tooltip` is unused; 120 `title=` attributes instead
- DESIGN.md 5 maps icon-button hints to Tooltip. `components/ui/tooltip.tsx` has no importers; icon buttons
  use `title`, which keyboard and touch users never see. Five raw outline opacities
  (`border-outline/15,20,30,40,50`) are a related loose end: pick two (`/20` dividers, `/40` group borders).
- **Fix:** either adopt `Tooltip` for icon-only `Button`s (the header tools, player bar first) or delete the
  component and keep `aria-label` + `title` deliberately. Normalise outline opacities.

---

## Patterns

- **Shared component missing → copies drift.** Segmented controls (F3), small inputs (F4), textareas (F11),
  badges (F9), toolbars (F13): each lacks one primitive and has 4–9 slightly different copies.
- **Focus is handled per element.** The global rule is right; local `outline-none` + `ring-*` overrides
  are what break it (F1, F2). Removing code fixes most of it.
- **Arbitrary pixel text sizes** stand in for a missing 13px/11px token (F8).

## What works

- `Button`, `Select`, `Input`, `Badge` and the menu content share the 2px outline, 8px radius,
  `surface-raised` fill and the `press` utility exactly as DESIGN.md 1.4 says.
- Default/sm scale is respected: 90 default and 92 `sm` buttons, 30 `Select`s, all without height overrides.
- Item menus (`ui/menu.tsx`, `shell/item-actions.tsx`) follow the DESIGN.md order and share one look for
  context and dropdown menus.
- Tick boxes and radios are global 16px accent (`index.css:249`); no per-site overrides found.
- Colours are tokens throughout; no hard-coded hex in feature code outside user-chosen pill colours.

## Recommended actions

1. **[P1] `/impeccable harden`**: F1 + F2 — fix `Button` focus, strip local ring overrides, add the e2e focus check.
2. **[P2] `/impeccable extract`**: F3, F4, F9, F10, F11 — `Segmented`/`PillTabs`, `Input size`, `Badge` variants,
   `DialogContent size`, `Textarea`; then replace call sites.
3. **[P2] `/impeccable layout`**: F5, F6, F7, F13 — put every control on 40/32px, share the play button and toolbar row.
4. **[P2] `/impeccable typeset`**: F8 — `text-meta`/`text-micro` tokens, one label style.
5. **[P3] `/impeccable polish`**: F12, F14, F15, then a final pass.

## Status (2026-12-10)

Fixed: F1 (Button focus ring), F2 (local ring overrides removed; the global `:focus-visible` rule draws it,
except the inset ring on virtual table rows), F4 (`Input size="sm"`, off-scale `h-9` removed), F5 (icon
buttons back on 32px), F7 (dialog and sheet close are `Button`s), F9 (source badge is a `Badge`), F12 (cards
press), F14 (selection bar order). Open: F3 (shared segmented control), F6 (shared play button size),
F8 (text tokens), F10 (dialog sizes), F11 (textarea), F13 (toolbar utility), F15 (tooltips).
