import { Check } from 'lucide-react'
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { Link } from 'react-router'

import { DownloadedTick } from '@/features/downloads/downloaded-tick'
import { useAlbumDownloaded } from '@/features/downloads/filter'
import type { Album, Artist } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { FlagMark, useAlbumFlags } from '@/features/library/flags'
import { formatDuration, plural } from '@/features/library/format'
import { albumActions, ContextActions, type Actions } from '@/features/shell/item-actions'
import { flash } from '@/lib/flash'
import { isPhoneLayout } from '@/lib/phone'
import { focus } from '@/lib/selection'
import { createStoredValue } from '@/lib/store'
import { accentForeground, isHex } from '@/lib/theme'
import { cn } from '@/lib/utils'

// Album and artist grids share one display model and one set of view options (DESIGN.md 2).

export type Placement = 'off' | 'text' | 'pill'
export type Corner = 'tl' | 'tr' | 'bl' | 'br'
export type FontSize = 's' | 'm' | 'l' | 'xl'
export type TextSpacing = 'xs' | FontSize
export type FieldStyle = {
  place: Placement
  corner: Corner
  bold: boolean
  italic: boolean
  font: FontSize
  /** Text only: sit on the line before, after a dot, instead of a line of its own. */
  inline?: boolean
  /** Pill only: 'accent' (the theme accent) or a #rrggbb colour; unset is the plain pill. */
  color?: string
}
export type GridDisplay = {
  size: number
  gap: number
  /** Phones (under lg): a fixed column count instead of the picture size (DESIGN.md 3). */
  cols?: number
  /** Wide screens: a fixed column count; unset sizes the columns by `size`. */
  deskCols?: number
  /** How far apart the lines of text under each picture are. */
  lines?: TextSpacing
  /** Albums: the issue icon on covers that break the rules in Settings (Issue Flags). */
  issues?: boolean
  /** How large the pills on the pictures are, over each field's own text size. */
  pill?: FontSize
  order: string[]
  fields: Record<string, FieldStyle>
}
export type GridField<T> = {
  id: string
  label: string
  value: (item: T) => string | null
  /** As pills, each of these is a pill of its own (a station's genres). */
  tags?: (item: T) => string[]
  /** What the value means, when it is only a symbol: its tooltip and its name for screen readers. */
  title?: (item: T) => string | null
}
export type GridStore = ReturnType<typeof createStoredValue<GridDisplay>>

export const GRID_SIZE = { min: 100, max: 320, step: 10 }
/** Grid options: columns and spacing as counts to tap. Wide screens also have Auto columns,
 * sized by the picture size slider. */
export const PHONE_COLS = [1, 2, 3, 4] as const
export const DESK_COLS = [3, 4, 5, 6, 8, 10] as const
export const GRID_GAPS = [0, 4, 8, 12, 16, 24, 32] as const
export const PHONE_COLS_DEFAULT = 2
export const FONT_SIZES: Record<FontSize, string> = {
  s: 'text-[11px]',
  m: 'text-[13px]',
  l: 'text-[14px]',
  xl: 'text-[16px]',
}
// Text spacing: between the lines, and the same room (px) above them as below them to the next row.
const LINE_HEIGHT: Record<TextSpacing, number> = { xs: 1.05, s: 1.25, m: 1.5, l: 1.7, xl: 1.9 }
const ROOM: Record<TextSpacing, number> = { xs: 2, s: 5, m: 10, l: 16, xl: 24 }
const FONT_PX: Record<FontSize, number> = { s: 11, m: 13, l: 14, xl: 16 }
/** The room above and below the text, so the gap from the picture to the first line's capitals looks
 * the same as from the last line's baseline to the next picture. A line is as tall as the page's own
 * text (1em) or its own size if larger, and stands on one baseline: both add air of their own, which
 * comes off here (0.73 and 0.24: Inter's capitals, and its room under the baseline). */
function textRoom(lines: TextSpacing, first: FontSize, last: FontSize): CSSProperties {
  const leading = (LINE_HEIGHT[lines] - 1.21) / 2 + 0.24
  const line = (f: FontSize) => `max(1em, ${FONT_PX[f]}px)`
  const extra = (f: FontSize) => `${leading.toFixed(3)} * (${line(f)} - 1em)`
  return {
    marginTop: `calc(${ROOM[lines]}px - ${extra(first)} - 0.73 * (${line(first)} - ${FONT_PX[first]}px))`,
    paddingBottom: `calc(${ROOM[lines]}px - ${extra(last)})`,
  }
}
/** Pills come in three sizes; an XL saved by an earlier version is L. */
export const pillSize = (size: FontSize | undefined) => (size === 'xl' ? 'l' : (size ?? 'm'))
const PILL_ZOOM = { s: 0.85, m: 1, l: 1.3 }
export const CORNERS: Corner[] = ['tl', 'tr', 'bl', 'br']
const CORNER_CLASS: Record<Corner, string> = {
  tl: 'top-1.5 left-1.5',
  tr: 'top-1.5 right-1.5 justify-end',
  bl: 'bottom-1.5 left-1.5',
  br: 'bottom-1.5 right-1.5 justify-end',
}

/** A field's style, or how it starts when first shown. The first field starts large and bold. */
export function fieldStyle(d: GridDisplay, id: string, lead = false): FieldStyle {
  return (
    d.fields[id] ?? {
      place: 'off',
      corner: 'tl',
      bold: lead,
      italic: false,
      font: lead ? 'l' : 'm',
    }
  )
}

/** Fields in the user's order; fields added later go last. */
export function orderedFields<T>(d: GridDisplay, fields: GridField<T>[]) {
  const rank = (id: string) => {
    const i = d.order.indexOf(id)
    return i < 0 ? d.order.length : i
  }
  return [...fields].sort((a, b) => rank(a.id) - rank(b.id))
}

/** The text lines under a cover: each shown text field with a value starts a line, unless it is
 * set to sit on the line before (Year · Label). */
export function textLines<T>(
  shown: { field: GridField<T>; style: FieldStyle }[],
  item: T,
): { id: string; value: string; style: FieldStyle }[][] {
  const lines: { id: string; value: string; style: FieldStyle }[][] = []
  let missing = false // the line before has nothing to say, so the next field starts it instead
  for (const { field, style } of shown) {
    if (style.place !== 'text') continue
    const value = field.value(item)
    if (!value) {
      if (!style.inline) missing = true
      continue
    }
    const last = lines[lines.length - 1]
    if (style.inline && last && !missing) last.push({ id: field.id, value, style })
    else lines.push([{ id: field.id, value, style }])
    missing = false
  }
  return lines
}

/** Inline colours for a pill, or none for the plain one. */
export function pillColors(color: string | undefined): CSSProperties | undefined {
  if (color === 'accent') return { background: 'var(--krill-accent)', color: 'var(--krill-accent-fg)' }
  if (color && isHex(color)) return { background: color, color: accentForeground(color) }
  return undefined
}

export const text = (font: FontSize, bold = false, inline = false): FieldStyle => ({
  place: 'text',
  corner: 'tl',
  bold,
  italic: false,
  font,
  ...(inline && { inline }),
})

export const ALBUM_FIELDS: GridField<Album>[] = [
  { id: 'title', label: 'Title', value: (a) => a.title },
  { id: 'album_artist', label: 'Album artist', value: (a) => a.album_artist },
  { id: 'year', label: 'Year', value: (a) => (a.year ? String(a.year) : null) },
  { id: 'genre', label: 'Genre', value: (a) => a.genre ?? null },
  { id: 'format', label: 'Format', value: (a) => a.format ?? null },
  { id: 'label', label: 'Label', value: (a) => a.label ?? null },
  { id: 'track_count', label: 'Tracks', value: (a) => plural(a.track_count, 'track') },
  {
    id: 'disc_count',
    label: 'Discs',
    value: (a) => (a.disc_count > 1 ? plural(a.disc_count, 'disc') : null),
  },
  { id: 'duration', label: 'Length', value: (a) => formatDuration(a.duration) },
]
// v2: per-field order, pill corner and type style (the first version kept placements only).
export const albumDisplay = createStoredValue<GridDisplay>('krill.albumGrid.v2', {
  size: 160,
  gap: 16,
  order: ALBUM_FIELDS.map((f) => f.id),
  fields: { title: text('l', true), album_artist: text('m'), year: text('m') },
})

export const ARTIST_FIELDS: GridField<Artist>[] = [
  { id: 'name', label: 'Name', value: (a) => a.name },
  {
    id: 'album_count',
    label: 'Albums',
    value: (a) => (a.album_count ? plural(a.album_count, 'album') : null),
  },
  { id: 'track_count', label: 'Tracks', value: (a) => plural(a.track_count, 'track') },
]
export const artistDisplay = createStoredValue<GridDisplay>('krill.artistGrid.v1', {
  size: 160,
  gap: 16,
  order: ARTIST_FIELDS.map((f) => f.id),
  fields: { name: text('l', true), album_count: text('m'), track_count: text('m', false, true) },
})

const fieldType = (st: FieldStyle) => cn(FONT_SIZES[st.font], st.bold && 'font-bold', st.italic && 'italic')

/** A field as a pill, or one pill for each of its tags. */
export function FieldPills<T>({
  field,
  style,
  item,
  size,
}: {
  field: GridField<T>
  style: FieldStyle
  item: T
  size?: FontSize
}) {
  const value = field.value(item)
  const title = field.title?.(item) ?? undefined
  return (field.tags?.(item) ?? (value ? [value] : [])).map((v) => (
    <span
      key={v}
      title={title}
      {...(title && { role: 'img', 'aria-label': title })}
      style={{ ...pillColors(style.color), zoom: PILL_ZOOM[pillSize(size)] }}
      className={cn(
        'max-w-full truncate rounded-full border-2 border-outline bg-surface px-2 py-px font-medium text-foreground',
        fieldType({ ...style, font: pillSize(style.font) }),
      )}
    >
      {v}
    </span>
  ))
}

/** The text lines of an item (textLines), all but the lead field in grey. */
export function FieldLines({ lines, lead }: { lines: ReturnType<typeof textLines>; lead?: string }) {
  return lines.map((line) => (
    <p key={line[0].id} className="truncate">
      {line.map((part, i) => (
        <Fragment key={part.id}>
          {i > 0 && <span className="text-muted-foreground"> · </span>}
          <span className={cn(fieldType(part.style), part.id !== lead && 'text-muted-foreground')}>
            {part.value}
          </span>
        </Fragment>
      ))}
    </p>
  ))
}

/** Up to two initials from a name ("The Band" gives "TB", "!!!" gives "?"). */
export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .map((w) => [...w.replace(/^[^\p{L}\p{N}]+/u, '')][0]?.toUpperCase() ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
  return letters || '?'
}

export type GridItemProps = { id: number; className: string; children: ReactNode }
const PlainItem = ({ className, children }: GridItemProps) => <li className={className}>{children}</li>

/** A grid of square (albums) or round (artists) pictures with the user's fields as text and pills. */
export function CoverGrid<T extends { id: number }>({
  items,
  fields,
  store,
  label,
  href,
  press,
  picture,
  onOpen,
  round = false,
  external = false,
  selected,
  onItemClick,
  onHold,
  actions,
  badge,
  rank,
  lead: leadBlock,
  Item,
}: {
  items: T[]
  fields: GridField<T>[]
  store: GridStore
  label: string
  href?: (item: T) => string
  /** Instead of `href`: the tiles are buttons, called this, that only do `onOpen` (play a station). */
  press?: (item: T) => string
  picture: (item: T, size: 256 | 512, className: string) => ReactNode
  onOpen?: (item: T) => void
  round?: boolean
  /** `href` is another site's page: open it in a new tab. */
  external?: boolean
  /** Selected item ids (Ctrl/Cmd- and Shift-click), shown with the accent ring and a tick. */
  selected?: Set<number>
  /** A click on item `index`; true when it was a selection click, so the item does not open. */
  onItemClick?: (index: number, e: MouseEvent) => boolean
  /** Touch and hold on item `index` selects it; without this it opens the item's menu. */
  onHold?: (index: number) => void
  /** The item's grouped actions, on right-click. */
  actions?: (item: T) => Actions
  /** A mark in the picture's bottom right corner, after any pills there. */
  badge?: (item: T) => ReactNode
  /** A number on the picture's top left corner, half off it. */
  rank?: (item: T, index: number) => number
  /** A block (an artist's or label's picture and details) in the grid's first two cells, so the
   * items flow beside it and on below it. */
  lead?: ReactNode
  /** The list item around each tile, for a grid whose items can be dragged. */
  Item?: ComponentType<GridItemProps>
}) {
  const d = store.use()
  const lead = fields[0]?.id
  const shown = orderedFields(d, fields).map((field) => ({
    field,
    style: fieldStyle(d, field.id, field.id === lead),
  }))
  // With text under the pictures its own room parts the rows, so both gaps around it are the same.
  const hasText = shown.some((f) => f.style.place === 'text')
  const pills = shown.filter((f) => f.style.place === 'pill')
  const grid = cn(
    'grid gap-x-[var(--grid-gap)] max-lg:grid-cols-[repeat(var(--grid-cols),minmax(0,1fr))]',
    !hasText && 'gap-y-[var(--grid-gap)]',
    d.deskCols
      ? 'lg:grid-cols-[repeat(var(--grid-desk-cols),minmax(0,1fr))]'
      : 'lg:grid-cols-[repeat(auto-fill,minmax(min(var(--grid-size),100%),1fr))]',
  )
  const vars = {
    '--grid-size': `${d.size}px`,
    '--grid-gap': `${d.gap}px`,
    '--grid-cols': d.cols ?? PHONE_COLS_DEFAULT,
    '--grid-desk-cols': d.deskCols,
  } as CSSProperties
  const Li = Item ?? PlainItem
  const list = (
    <ul aria-label={label} className={leadBlock ? 'contents' : grid} style={leadBlock ? undefined : vars}>
      {items.map((item, index) => {
        const lines = textLines(shown, item)
        const isSelected = selected?.has(item.id) ?? false
        const mark = badge?.(item)
        const wrap = (el: ReactElement) =>
          actions ? (
            <ContextActions actions={() => actions(item)} onHold={onHold && (() => onHold(index))}>
              {el}
            </ContextActions>
          ) : (
            el
          )
        const tile = {
          onClick: (e: MouseEvent<HTMLElement>) => {
            const t = e.currentTarget.querySelector<HTMLElement>('[data-tile]')
            if (t && isPhoneLayout()) flash(t, 0.93)
            if (onItemClick?.(index, e)) e.preventDefault()
            else onOpen?.(item)
          },
          className: cn('group block rounded-md pointer-coarse:select-none', round && 'text-center'),
        }
        const inside = (
          <>
            <div
              data-tile=""
              className="relative transition-transform group-hover:-translate-y-0.5 max-lg:duration-100 max-lg:group-active:scale-[0.96]"
            >
              {picture(
                item,
                d.size > 220 ? 512 : 256,
                cn(
                  'group- group-',
                  round && 'rounded-full',
                  isSelected && 'ring-4 ring-[var(--krill-accent)]',
                ),
              )}
              {isSelected && (
                <span className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full border-2 border-outline bg-[var(--krill-accent)] text-[var(--krill-accent-fg)]">
                  <Check className="size-4" aria-hidden="true" />
                  <span className="sr-only">Selected</span>
                </span>
              )}
              {rank && (
                <span className="absolute -top-3 -left-3 z-1 flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-outline bg-[var(--krill-accent)] px-1 text-[13px] font-bold text-[var(--krill-accent-fg)] tabular-nums">
                  <span className="sr-only">Rank </span>
                  {rank(item, index)}
                </span>
              )}
              {CORNERS.map((c) => {
                const here = pills.filter((f) => f.style.corner === c && f.field.value(item))
                return (
                  (here.length > 0 || (c === 'br' && mark)) && (
                    <div
                      key={c}
                      className={cn(
                        'absolute flex max-w-[calc(100%-0.75rem)] flex-wrap items-center gap-1',
                        CORNER_CLASS[c],
                      )}
                    >
                      {here.map((f) => (
                        <FieldPills key={f.field.id} {...f} item={item} size={d.pill} />
                      ))}
                      {c === 'br' && mark}
                    </div>
                  )
                )
              })}
            </div>
            {hasText && (
              <div
                style={{
                  lineHeight: LINE_HEIGHT[d.lines ?? 'm'],
                  ...textRoom(
                    d.lines ?? 'm',
                    lines[0]?.[0].style.font ?? 'm',
                    lines.at(-1)?.[0].style.font ?? 'm',
                  ),
                }}
              >
                <FieldLines lines={lines} lead={lead} />
              </div>
            )}
          </>
        )
        return (
          <Li key={item.id} id={item.id} className="group/item relative min-w-0">
            {wrap(
              href ? (
                <Link
                  to={href(item)}
                  {...(external && { target: '_blank', rel: 'noreferrer noopener' })}
                  {...tile}
                >
                  {inside}
                </Link>
              ) : (
                <button type="button" {...tile} className={cn(tile.className, 'w-full text-left')}>
                  <span className="sr-only">{press?.(item)}</span>
                  {inside}
                </button>
              ),
            )}
          </Li>
        )
      })}
    </ul>
  )
  if (!leadBlock) return list
  return (
    <LeadGrid className={grid} style={vars} lead={leadBlock}>
      {list}
    </LeadGrid>
  )
}

/** The lead block takes two columns when the grid has three or more, so items sit beside it;
 * otherwise a whole row. The list inside uses display: contents, so its items join this grid and
 * stay a list for screen readers. */
function LeadGrid({
  lead,
  children,
  className,
  style,
}: {
  lead: ReactNode
  children: ReactNode
  className: string
  style: CSSProperties
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const sizes = JSON.stringify(style) // the art size and spacing sliders change the column count
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWide(getComputedStyle(el).gridTemplateColumns.split(' ').length >= 3)
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    return () => resize.disconnect()
  }, [sizes])
  return (
    <div ref={ref} className={className} style={style}>
      <div className={cn('pb-5', wide ? 'col-span-2' : 'col-span-full')}>{lead}</div>
      {children}
    </div>
  )
}

export function AlbumGrid({
  albums,
  selected,
  onItemClick,
  onHold,
  lead,
  actions = albumActions,
  rank,
  Item,
}: {
  albums: Album[]
  selected?: Set<number>
  onItemClick?: (index: number, e: MouseEvent) => boolean
  onHold?: (index: number) => void
  lead?: ReactNode
  actions?: (album: Album) => Actions
  rank?: (album: Album, index: number) => number
  Item?: ComponentType<GridItemProps>
}) {
  const downloaded = useAlbumDownloaded()
  const flags = useAlbumFlags(!!albumDisplay.use().issues)
  return (
    <CoverGrid
      lead={lead}
      items={albums}
      selected={selected}
      onItemClick={onItemClick}
      onHold={onHold}
      fields={ALBUM_FIELDS}
      store={albumDisplay}
      label="Albums"
      href={(a) => `/albums/${a.id}`}
      actions={actions}
      rank={rank}
      Item={Item}
      badge={(a) => (
        <>
          {flags.has(a.id) && <FlagMark flags={flags.get(a.id) ?? []} />}
          {downloaded(a) && <DownloadedTick />}
        </>
      )}
      onOpen={(a) => focus.set({ kind: 'album', id: a.id })}
      picture={(a, size, className) => (
        <Cover kind="album" id={a.has_art ? a.id : null} size={size} className={className} />
      )}
    />
  )
}
