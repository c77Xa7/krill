import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState, type CSSProperties, type PointerEvent } from 'react'
import { Link, useNavigate } from 'react-router'

import type { TrackRow } from '@/features/library/api'
import { TrackArt } from '@/features/library/cover'
import { plural } from '@/features/library/format'
import { player, playable } from '@/features/player'
import { SelectionBar } from '@/features/plans/selection-bar'
import {
  ColumnMenu,
  compareRaw,
  localValues,
  matches,
  type ColumnFilters,
  type SortDir,
} from '@/features/tracks/column-filter'
import {
  COLUMNS,
  cellContent,
  formatValue,
  rawValue,
  type ColumnLayout,
  type ColumnMeta,
} from '@/features/tracks/columns'
import { ContextActions, trackActions } from '@/features/shell/item-actions'
import { useMultiSelect } from '@/lib/multi-select'
import { isPhoneLayout, usePhoneLayout } from '@/lib/phone'
import { flash } from '@/lib/flash'
import { focusedTrack } from '@/lib/selection'
import { cn } from '@/lib/utils'

const ART = 48 // the artwork's column
/** Phones show only #, Title and Time, and Artist where asked (`phoneArtist`). */
const PHONE = new Set(['track_no', 'title', 'duration'])

/** A tracklist that sorts, filters and selects in the browser (album and folder pages): the
 * columns come from the user's layout, and each header resizes, sorts and filters. */
export function LocalTracksTable({
  tracks,
  layout,
  onLayoutChange,
  label,
  phoneArtist = false,
}: {
  tracks: TrackRow[]
  layout: ColumnLayout
  onLayoutChange: (l: ColumnLayout) => void
  label: string
  /** Phones show the artist too: an album by various artists. */
  phoneArtist?: boolean
}) {
  const onPhone = (id: string) => PHONE.has(id) || (phoneArtist && id === 'artist')
  const focused = focusedTrack.use()
  const navigate = useNavigate()
  const { selected, click, hold, clear } = useMultiSelect()
  const [sort, setSort] = useState<{ id: string; dir: SortDir } | null>(null)
  const [filters, setFilters] = useState<ColumnFilters>({})
  const cols = layout.order
    .filter((id) => !layout.hidden.includes(id))
    .flatMap((id) => COLUMNS.filter((c) => c.id === id))
  const multiDisc = new Set(tracks.map((t) => t.disc_no ?? 1)).size > 1
  const phone = usePhoneLayout()
  // Phones: room for three digits, or a disc and a track number, and no more.
  const width = (id: string) =>
    phone && id === 'track_no'
      ? multiDisc
        ? 52
        : 38
      : (layout.widths[id] ?? COLUMNS.find((c) => c.id === id)?.size ?? 100)

  const passing = (except?: string) =>
    tracks.filter((t) =>
      Object.entries(filters).every(([id, f]) => id === except || matches(rawValue(id, t), f)),
    )
  const rows = passing()
  if (sort) {
    const dir = sort.dir === 'asc' ? 1 : -1
    rows.sort((a, b) => dir * compareRaw(rawValue(sort.id, a), rawValue(sort.id, b)))
  }
  const ids = rows.map((t) => t.id)
  const chosen = ids.filter((id) => selected.has(id))
  const menu = (targets: number[], row: TrackRow | undefined) =>
    trackActions(targets, row, (path) => void navigate(path))

  function startResize(id: string, e: PointerEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    const th = e.currentTarget.parentElement
    const start = th?.getBoundingClientRect().width ?? width(id)
    const x0 = e.clientX
    const move = (ev: globalThis.PointerEvent) =>
      onLayoutChange({
        ...layout,
        widths: { ...layout.widths, [id]: Math.round(Math.min(1200, Math.max(40, start + ev.clientX - x0))) },
      })
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  function resetWidth(id: string) {
    const widths = Object.fromEntries(Object.entries(layout.widths).filter(([k]) => k !== id))
    onLayoutChange({ ...layout, widths })
  }

  return (
    <div>
      {chosen.length > 0 && (
        <div className="-mx-6 mb-2 max-lg:contents">
          <SelectionBar
            target={{ track_ids: chosen }}
            count={plural(chosen.length, 'track')}
            label={plural(chosen.length, 'selected track')}
            actions={() =>
              menu(chosen, chosen.length === 1 ? rows.find((t) => t.id === chosen[0]) : undefined)
            }
            onClear={clear}
          />
        </div>
      )}
      <div className="overflow-x-auto">
        {/* Title takes the spare width until it is resized; the table scrolls once the columns
            no longer fit. */}
        <table
          aria-label={label}
          className="w-full table-fixed border-separate border-spacing-x-0 border-spacing-y-1.5 text-sm sm:min-w-[var(--table-min)] lg:border-spacing-y-1"
          style={
            {
              '--table-min': `${cols.reduce((sum, c) => sum + width(c.id as string), phone ? 0 : ART)}px`,
            } as CSSProperties
          }
        >
          <thead>
            {/* Set apart from the rows: a raised card, where each row is a card too. From sm up its cells
                make the card: WebKit can cut a clipped header row off after its first cell. */}
            <tr className="text-left text-[13px] font-semibold text-foreground max-sm:[clip-path:inset(0_round_8px)] [&>th]:bg-surface-raised sm:[&>th:first-child]:rounded-l-lg sm:[&>th:last-child]:rounded-r-lg lg:[&>th]:bg-accent">
              {!phone && (
                <th scope="col" style={{ width: ART }}>
                  <span className="sr-only">Artwork</span>
                </th>
              )}
              {cols.map((c) => {
                const id = c.id as string
                const meta = c.meta as ColumnMeta
                const dir = sort?.id === id ? sort.dir : null
                return (
                  <th
                    key={id}
                    scope="col"
                    aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    style={
                      id === 'title' && !layout.widths.title
                        ? undefined
                        : // On a phone the artist leaves the title the larger part.
                          { width: id === 'artist' ? `min(${width(id)}px, 32vw)` : width(id) }
                    }
                    className={cn(
                      'relative py-1 pr-3 font-semibold first:pr-0 first:pl-2 max-lg:first:pl-2.5',
                      !onPhone(id) && 'hidden sm:table-cell',
                    )}
                  >
                    <div className={cn('flex items-center gap-0.5', meta.align === 'right' && 'justify-end')}>
                      <button
                        type="button"
                        className={cn(
                          'flex min-w-0 items-center gap-1 py-1 hover:underline',
                          dir && 'font-bold',
                        )}
                        aria-label={`Sort by ${meta.label}`}
                        onClick={() =>
                          setSort(dir === 'asc' ? { id, dir: 'desc' } : dir ? null : { id, dir: 'asc' })
                        }
                      >
                        <span className="truncate">{meta.label}</span>
                        {dir &&
                          (dir === 'desc' ? (
                            <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
                          ))}
                      </button>
                      {!(phone && id === 'track_no') && (
                        <ColumnMenu
                          field={id}
                          label={meta.label}
                          sort={dir}
                          onSort={(d) => setSort(d ? { id, dir: d } : null)}
                          filter={filters[id]}
                          onFilter={(f) => {
                            const rest = Object.fromEntries(Object.entries(filters).filter(([k]) => k !== id))
                            setFilters(f ? { ...rest, [id]: f } : rest)
                          }}
                          values={(search) =>
                            localValues(
                              passing(id).map((t) => rawValue(id, t)),
                              search,
                            )
                          }
                          valuesKey={['local-values', label, id, filters, tracks.map((t) => t.id)]}
                          format={(v) => formatValue(id, v)}
                          replaceTarget={ids.length ? { track_ids: ids } : null}
                        />
                      )}
                    </div>
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Resize ${meta.label}`}
                      onPointerDown={(e) => startResize(id, e)}
                      onDoubleClick={() => resetWidth(id)}
                      className="absolute top-1.5 right-0.5 bottom-1.5 w-1.5 cursor-col-resize touch-none rounded-full hover:bg-primary"
                    />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((t, index) => (
              <ContextActions
                key={t.id}
                actions={() => menu(selected.has(t.id) ? chosen : [t.id], t)}
                onHold={() => hold(ids, index)}
              >
                <tr
                  data-track-row=""
                  // Clicking a row shows the track in the Info panel; the title link opens its page.
                  // Ctrl/Cmd- and Shift-click, or touch and hold, select rows instead. Phones have no Info panel: a tap
                  // plays from that row (the title is not a link there).
                  onClick={(e) => {
                    flash(e.currentTarget)
                    if (click(ids, index, e)) {
                      e.preventDefault()
                      window.getSelection()?.removeAllRanges()
                    } else if (isPhoneLayout()) void player.playTracks(rows.map(playable), index)
                    else focusedTrack.set(t.id)
                  }}
                  onDoubleClick={() => !isPhoneLayout() && void player.playTracks(rows.map(playable), index)}
                  onKeyDown={(e) => e.key === 'Escape' && clear()}
                  className={cn(
                    // Each row is a card of its own; on phones a big one, as a tap plays it.
                    'hover:bg-accent [clip-path:inset(0_round_8px)] pointer-coarse:select-none max-lg:cursor-pointer max-lg:transition-colors max-lg:active:bg-accent',
                    focused !== t.id && !selected.has(t.id) && 'bg-surface lg:bg-surface-raised',
                    focused === t.id && 'bg-accent',
                    selected.has(t.id) && 'bg-accent shadow-[inset_4px_0_0_var(--krill-accent)]',
                  )}
                >
                  {!phone && (
                    <td className="p-1 pl-1.5">
                      <TrackArt track={t} />
                    </td>
                  )}
                  {cols.map((c) => {
                    const id = c.id as string
                    const meta = c.meta as ColumnMeta
                    return (
                      <td
                        key={id}
                        className={cn(
                          'truncate py-2 pr-3 first:pl-2 max-lg:py-4.5 max-lg:first:pl-2.5',
                          id === 'track_no' && 'max-lg:pr-1',
                          id === 'title' && 'max-lg:text-[15px]',
                          id !== 'title' && 'text-muted-foreground',
                          meta.mono && 'font-mono text-[13px] tabular-nums',
                          meta.align === 'right' && 'text-right',
                          !onPhone(id) && 'hidden sm:table-cell',
                        )}
                      >
                        {id === 'title' ? (
                          <Link
                            to={`/tracks/${t.id}`}
                            className="block truncate font-medium hover:underline max-lg:pointer-events-none"
                          >
                            {t.title ?? t.file_name}
                            {selected.has(t.id) && <span className="sr-only"> (selected)</span>}
                          </Link>
                        ) : id === 'album' && t.album_id ? (
                          <Link to={`/albums/${t.album_id}`} className="hover:underline">
                            {t.album}
                          </Link>
                        ) : id === 'track_no' ? (
                          `${multiDisc && t.disc_no ? `${t.disc_no}-` : ''}${t.track_no ?? '·'}`
                        ) : (
                          cellContent(c, t)
                        )}
                      </td>
                    )
                  })}
                </tr>
              </ContextActions>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="py-6 text-center text-muted-foreground">
            No tracks match the column filters.{' '}
            <button type="button" className="font-semibold underline" onClick={() => setFilters({})}>
              Clear them
            </button>
          </p>
        )}
      </div>
    </div>
  )
}
