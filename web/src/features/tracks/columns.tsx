import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CellContext, ColumnDef } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, Columns3, Eye, EyeOff, Heart } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { TrackRow } from '@/features/library/api'
import { formatDuration, starsText } from '@/features/library/format'
import { ViewControl } from '@/features/shell/view-menu'
import { VIRTUAL, virtualId, virtualLabel, type VirtualTag } from '@/features/tracks/virtual-tags'
import { VirtualTagsDialog } from '@/features/tracks/virtual-tags-dialog'
import { getUserSettings, putUserSetting, savedSettings } from '@/lib/user-settings'

export interface ColumnMeta {
  label: string
  mono?: boolean
  align?: 'right'
}

const date = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : '')

/** Every column the tracks table offers. Column ids are also the query engine's sort fields. */
export const COLUMNS: ColumnDef<TrackRow>[] = [
  {
    id: 'track_no',
    accessorFn: (t) => t.track_no,
    size: 52,
    meta: { label: '#', mono: true },
  },
  {
    id: 'title',
    accessorFn: (t) => t.title ?? t.file_name,
    size: 280,
    meta: { label: 'Title' },
    cell: (c) => <span className="font-medium text-foreground">{c.getValue<string>()}</span>,
  },
  { id: 'artist', accessorKey: 'artist', size: 200, meta: { label: 'Artist' } },
  { id: 'album_artist', accessorKey: 'album_artist', size: 180, meta: { label: 'Album Artist' } },
  { id: 'album', accessorKey: 'album', size: 200, meta: { label: 'Album' } },
  { id: 'genre', accessorKey: 'genre', size: 120, meta: { label: 'Genre' } },
  { id: 'year', accessorKey: 'year', size: 64, meta: { label: 'Year', mono: true, align: 'right' } },
  { id: 'disc_no', accessorKey: 'disc_no', size: 56, meta: { label: 'Disc', mono: true, align: 'right' } },
  {
    id: 'duration',
    accessorFn: (t) => formatDuration(t.duration),
    size: 72,
    meta: { label: 'Time', mono: true, align: 'right' },
  },
  {
    id: 'rating',
    accessorFn: (t) => t.rating,
    size: 92,
    meta: { label: 'Rating' },
    cell: (c) => {
      const r = c.getValue<number | null>()
      if (r == null) return <span className="sr-only">Unrated</span>
      return (
        <span className="text-foreground" role="img" aria-label={`${r / 20} stars`}>
          {starsText(r)}
        </span>
      )
    },
  },
  {
    id: 'loved',
    accessorKey: 'loved',
    size: 52,
    meta: { label: 'Loved' },
    cell: (c) =>
      c.getValue<boolean>() ? (
        <Heart className="size-4 fill-current" aria-label="Loved" />
      ) : (
        <span className="sr-only">Not loved</span>
      ),
  },
  {
    id: 'play_count',
    accessorKey: 'play_count',
    size: 64,
    meta: { label: 'Plays', mono: true, align: 'right' },
  },
  { id: 'last_played', accessorFn: (t) => date(t.last_played), size: 110, meta: { label: 'Last Played' } },
  { id: 'added', accessorFn: (t) => date(t.added), size: 110, meta: { label: 'Added' } },
  {
    id: 'format',
    accessorFn: (t) => t.format.toUpperCase(),
    size: 72,
    meta: { label: 'Format', mono: true },
  },
  { id: 'codec', accessorKey: 'codec', size: 90, meta: { label: 'Codec', mono: true } },
  {
    id: 'bitrate',
    accessorFn: (t) => (t.bitrate ? `${Math.round(t.bitrate / 1000)}k` : ''),
    size: 72,
    meta: { label: 'Bitrate', mono: true, align: 'right' },
  },
  {
    id: 'sample_rate',
    accessorFn: (t) => (t.sample_rate ? `${(t.sample_rate / 1000).toFixed(1)}k` : ''),
    size: 80,
    meta: { label: 'Sample Rate', mono: true, align: 'right' },
  },
  {
    id: 'bit_depth',
    accessorKey: 'bit_depth',
    size: 60,
    meta: { label: 'Bits', mono: true, align: 'right' },
  },
  {
    id: 'file_size',
    accessorFn: (t) => `${(t.file_size / 1_048_576).toFixed(1)} MB`,
    size: 84,
    meta: { label: 'Size', mono: true, align: 'right' },
  },
  { id: 'path', accessorKey: 'path', size: 320, meta: { label: 'Path', mono: true } },
]

/** The user's virtual tags as columns; the server answers their values in the same order. */
export const virtualColumns = (tags: VirtualTag[]): ColumnDef<TrackRow>[] =>
  tags.map((tag, i) => ({
    id: virtualId(tag),
    accessorFn: (t) => t.virtual?.[i] ?? '',
    size: 180,
    meta: { label: tag.name },
  }))

/** A cell's content for a row, without TanStack's row model (rows come from sparse pages). */
export function cellContent(col: ColumnDef<TrackRow>, t: TrackRow): ReactNode {
  const value =
    'accessorFn' in col && col.accessorFn
      ? col.accessorFn(t, 0)
      : 'accessorKey' in col
        ? t[col.accessorKey as keyof TrackRow]
        : null
  if (typeof col.cell === 'function')
    return col.cell({ getValue: () => value, renderValue: () => value } as CellContext<TrackRow, unknown>)
  return typeof value === 'string' || typeof value === 'number' ? value : null
}

/** A track's raw value for a column, as the query engine compares and sorts it. */
export function rawValue(id: string, t: TrackRow): unknown {
  if (id === 'title') return t.title ?? t.file_name
  return t[id as keyof TrackRow]
}

/** A raw value as the column shows it (column filter value lists). */
export function formatValue(id: string, v: string | number | boolean): string {
  if (id === 'rating' && typeof v === 'number') return starsText(v) || '0 stars'
  if (id === 'loved') return v ? 'Loved' : 'Not loved'
  const col = COLUMNS.find((c) => c.id === id)
  const shown =
    col && 'accessorFn' in col && col.accessorFn ? col.accessorFn({ [id]: v } as unknown as TrackRow, 0) : v
  return String(shown ?? v)
}

export const COLUMN_IDS = COLUMNS.map((c) => c.id as string)
export const columnLabel = (id: string) =>
  id.startsWith(VIRTUAL)
    ? virtualLabel(id)
    : ((COLUMNS.find((c) => c.id === id)?.meta as ColumnMeta | undefined)?.label ?? id)

export interface ColumnLayout {
  order: string[]
  hidden: string[]
  widths: Record<string, number>
  /** Phones: the album artwork, always the first column. Wide screens always show it. */
  art?: boolean
}

export const DEFAULT_LAYOUT: ColumnLayout = {
  order: COLUMN_IDS,
  hidden: COLUMN_IDS.filter(
    (id) =>
      ![
        'track_no',
        'title',
        'artist',
        'album_artist',
        'album',
        'year',
        'genre',
        'rating',
        'duration',
        'format',
      ].includes(id),
  ),
  widths: {},
}

/** The album page's tracklist: the album and its artist are already in the page header. */
export const ALBUM_LAYOUT: ColumnLayout = {
  order: COLUMN_IDS,
  hidden: COLUMN_IDS.filter((id) => !['track_no', 'title', 'artist', 'duration'].includes(id)),
  widths: {},
}

/** The Tracks tab on phones: its own columns, set apart from the desktop's. */
export const PHONE_TRACK_LAYOUT: ColumnLayout = {
  order: COLUMN_IDS,
  hidden: COLUMN_IDS.filter((id) => !['title', 'artist', 'duration'].includes(id)),
  // Narrow enough that title, artist and time fit a phone; the title takes the rest.
  widths: { artist: 124, duration: 76 },
}

/** A folder's tracklist: tracks there can come from several albums. */
export const FOLDER_LAYOUT: ColumnLayout = {
  order: COLUMN_IDS,
  hidden: COLUMN_IDS.filter(
    (id) => !['track_no', 'title', 'artist', 'album', 'format', 'duration'].includes(id),
  ),
  widths: {},
}

/** `defaults` with the virtual tags last, shown on wide screens. */
export const withVirtual = (defaults: ColumnLayout, tags: VirtualTag[], phone: boolean): ColumnLayout => {
  const ids = tags.map(virtualId)
  return {
    ...defaults,
    order: [...defaults.order, ...ids],
    hidden: phone ? [...defaults.hidden, ...ids] : defaults.hidden,
  }
}

/** Accept a stored layout, dropping unknown columns and appending new ones. */
export function parseLayout(v: unknown, defaults: ColumnLayout = DEFAULT_LAYOUT): ColumnLayout {
  if (!v || typeof v !== 'object') return defaults
  const l = v as Partial<ColumnLayout>
  const known = new Set(defaults.order)
  const order = Array.isArray(l.order) ? l.order.filter((id) => known.has(id)) : []
  const missing = defaults.order.filter((id) => !order.includes(id))
  const hidden = Array.isArray(l.hidden) ? l.hidden.filter((id) => known.has(id)) : defaults.hidden
  const widths: Record<string, number> = {}
  for (const [k, w] of Object.entries(l.widths ?? {})) {
    if (known.has(k) && typeof w === 'number' && w >= 40 && w <= 1200) widths[k] = w
  }
  return {
    order: [...order, ...missing],
    hidden: [...hidden, ...missing.filter((id) => defaults.hidden.includes(id))],
    widths,
    ...(l.art === true && { art: true }),
  }
}

export const TRACK_COLUMNS_KEY = 'ui.track_columns'
export const PHONE_TRACK_COLUMNS_KEY = 'ui.track_columns.phone'
export const ALBUM_COLUMNS_KEY = 'ui.album_track_columns'
export const FOLDER_COLUMNS_KEY = 'ui.folder_track_columns'

export function useUserSettings() {
  return useQuery({
    queryKey: ['user-settings'],
    queryFn: getUserSettings,
    // What this device last knew, already stale, so it shows at once (and offline) and is
    // still fetched.
    initialData: () => savedSettings.get() ?? undefined,
    initialDataUpdatedAt: 0,
    staleTime: 24 * 3600_000,
  })
}

/** The user's column layout for one table, saved to their server settings (debounced). */
export function useColumnLayout(
  key = TRACK_COLUMNS_KEY,
  defaults = DEFAULT_LAYOUT,
): [ColumnLayout, (next: ColumnLayout) => void] {
  const qc = useQueryClient()
  const settings = useUserSettings()
  const layout = parseLayout(settings.data?.[key], defaults)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const set = (next: ColumnLayout) => {
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [key]: next }))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void putUserSetting(key, next).catch(() => undefined), 500)
  }
  return [layout, set]
}

/** Show, hide and reorder a table's columns. */
export function ColumnChooser({
  layout,
  onChange,
  defaults = DEFAULT_LAYOUT,
  resizable = true,
  phone = false,
  virtual = false,
}: {
  layout: ColumnLayout
  onChange: (l: ColumnLayout) => void
  defaults?: ColumnLayout
  resizable?: boolean
  /** Shown on phones too (the Tracks tab's table view); elsewhere they have fixed columns. */
  phone?: boolean
  /** Offer the user's virtual tags. */
  virtual?: boolean
}) {
  const [editing, setEditing] = useState(false)
  function move(i: number, by: number) {
    const order = [...layout.order]
    const j = i + by
    if (j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    onChange({ ...layout, order })
  }
  function toggle(id: string) {
    const hidden = layout.hidden.includes(id) ? layout.hidden.filter((h) => h !== id) : [...layout.hidden, id]
    if (hidden.length < layout.order.length) onChange({ ...layout, hidden })
  }
  const control = (
    <ViewControl id="view" Icon={Columns3} label="Columns" className={phone ? undefined : 'max-sm:hidden'}>
      {(trigger, panel) => (
        <Popover {...panel.root}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent className="w-72" {...panel.content}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-bold">Columns</h2>
              <Button variant="ghost" size="sm" onClick={() => onChange(defaults)}>
                Reset
              </Button>
            </div>
            <ul className="flex max-h-80 flex-col overflow-y-auto" aria-label="Columns, in order">
              {phone && (
                <li className="flex items-center gap-1 rounded-md px-1 hover:bg-accent">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={!!layout.art}
                    aria-label={`${layout.art ? 'Hide' : 'Show'} Artwork`}
                    onClick={() => onChange({ ...layout, art: !layout.art })}
                  >
                    {layout.art ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                  </Button>
                  <span className={layout.art ? 'flex-1 font-medium' : 'flex-1 text-muted-foreground'}>
                    Artwork
                  </span>
                  <span className="pr-2 text-[12px] text-muted-foreground">Always first</span>
                </li>
              )}
              {layout.order.map((id, i) => {
                const shown = !layout.hidden.includes(id)
                const label = columnLabel(id)
                return (
                  <li key={id} className="flex items-center gap-1 rounded-md px-1 hover:bg-accent">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-pressed={shown}
                      aria-label={`${shown ? 'Hide' : 'Show'} ${label}`}
                      onClick={() => toggle(id)}
                    >
                      {shown ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                    </Button>
                    <span className={shown ? 'flex-1 font-medium' : 'flex-1 text-muted-foreground'}>
                      {label}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${label} left`}
                      onClick={() => move(i, -1)}
                      disabled={i === 0}
                    >
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${label} right`}
                      onClick={() => move(i, 1)}
                      disabled={i === layout.order.length - 1}
                    >
                      <ArrowDown aria-hidden="true" />
                    </Button>
                  </li>
                )
              })}
            </ul>
            <p className="mt-2 text-[12px] text-muted-foreground">
              {resizable && 'Drag a header’s right edge to resize. '}Saved to your account.
            </p>
            {virtual && (
              <Button variant="outline" size="sm" className="mt-2" onClick={() => setEditing(true)}>
                Virtual tags…
              </Button>
            )}
          </PopoverContent>
        </Popover>
      )}
    </ViewControl>
  )
  return (
    <>
      {control}
      {virtual && <VirtualTagsDialog open={editing} onClose={() => setEditing(false)} />}
    </>
  )
}
