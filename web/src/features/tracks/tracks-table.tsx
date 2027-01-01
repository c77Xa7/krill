import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { getCoreRowModel, useReactTable, type ColumnSizingState, type Updater } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, Play, ListEnd, ListStart } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/menu'
import {
  columnValues,
  queryTracks,
  type SortKey,
  type TrackQuery,
  type TrackRow,
} from '@/features/library/api'
import { TrackArt } from '@/features/library/cover'
import { formatDuration, plural } from '@/features/library/format'
import { player, playable } from '@/features/player'
import { PhoneSelectionBar } from '@/features/plans/selection-bar'
import { ActionMenuItems, trackActions, type Actions } from '@/features/shell/item-actions'
import { ColumnMenu, type ColumnFilters } from '@/features/tracks/column-filter'
import {
  COLUMNS,
  cellContent,
  formatValue,
  virtualColumns,
  type ColumnLayout,
  type ColumnMeta,
} from '@/features/tracks/columns'
import type { VirtualTag } from '@/features/tracks/virtual-tags'
import { flash } from '@/lib/flash'
import { useHold } from '@/lib/hold'
import { usePhoneLayout } from '@/lib/phone'
import { focusedTrack } from '@/lib/selection'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// Rows load in pages of 500 addressed by offset, so dragging the scrollbar anywhere loads
// only the pages in view.
const PAGE = 500
const ROW = 48 // a 44px card and 4px between them
const ART = 52 // the artwork's column
const PHONE_ROW = 64 // phones, list and table: a 56px card like the album page's rows, and 8px between them

const NONE: VirtualTag[] = []

export interface TracksTableProps {
  /** Phones: fixed two-line rows in place of the columns, so nothing scrolls sideways. */
  list?: boolean
  query: TrackQuery
  /** The user's virtual tags, for their columns. */
  virtualTags?: VirtualTag[]
  layout: ColumnLayout
  onLayoutChange?: (l: ColumnLayout) => void
  onSortChange?: (sort: SortKey[]) => void
  selected: Set<number>
  onSelectedChange: (s: Set<number>) => void
  onTotal?: (n: number | null) => void
  label: string
  /** Excel-style filters per column; `valuesQuery` is the query a column's value list comes from
   * (every filter except that column's own). */
  columnFilters?: ColumnFilters
  onColumnFiltersChange?: (f: ColumnFilters) => void
  valuesQuery?: (field: string) => TrackQuery
}

export function TracksTable({
  list: listView = false,
  query,
  virtualTags = NONE,
  layout,
  onLayoutChange,
  onSortChange,
  selected,
  onSelectedChange,
  onTotal,
  label,
  columnFilters = {},
  onColumnFiltersChange,
  valuesQuery,
}: TracksTableProps) {
  const navigate = useNavigate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(0)
  // Where a Shift selection starts: a row of this very list, so none after a new sort or filter.
  const listKey = JSON.stringify(query)
  const [held, setHeld] = useState<{ index: number; list: string } | null>(null)
  const anchor = held?.list === listKey ? held.index : null
  const setAnchor = (index: number) => setHeld({ index, list: listKey })
  // Raised by every selection and new list: a range still loading its rows then gives up.
  const ranges = useRef(0)
  useEffect(() => () => void ranges.current++, [listKey])
  const [menuRow, setMenuRow] = useState<TrackRow | null>(null)
  const focused = focusedTrack.use()

  const qc = useQueryClient()
  const patterns = virtualTags.map((t) => t.pattern)
  const tagKey = JSON.stringify(virtualTags)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- by content: the array is new every time
  const columns = useMemo(() => [...COLUMNS, ...virtualColumns(virtualTags)], [tagKey])
  const pageKey = (p: number) => ['track-query', query, p, ...(patterns.length ? [patterns] : [])]
  const pageQuery = (p: number) => ({
    queryKey: pageKey(p),
    queryFn: () => queryTracks(query, { offset: p * PAGE, limit: PAGE, with_total: p === 0 }, patterns),
    staleTime: 60_000,
  })
  const first = useQuery(pageQuery(0))
  const total = first.data?.total ?? null
  const count = total ?? first.data?.items.length ?? 0
  useEffect(() => onTotal?.(first.isSuccess ? total : null), [onTotal, total, first.isSuccess])

  const sortOf = (id: string) => query.sort?.findIndex((s) => s.field === id) ?? -1
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table v8 is not compiler-safe; this component opts out.
  const table = useReactTable({
    // Only headers and sizing come from TanStack Table; rows render from the page cache.
    data: [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    columnResizeMode: 'onChange',
    defaultColumn: { minSize: 40, maxSize: 1200 },
    state: {
      columnOrder: layout.order,
      columnVisibility: Object.fromEntries(layout.hidden.map((id) => [id, false])),
      columnSizing: layout.widths,
    },
    onColumnSizingChange: (u: Updater<ColumnSizingState>) => {
      const widths = typeof u === 'function' ? u(layout.widths) : u
      onLayoutChange?.({ ...layout, widths })
    },
  })
  const width = table.getVisibleLeafColumns().reduce((n, c) => n + c.getSize(), 0)
  // Phones: the user's phone columns as cards, like an album's tracklist, the title taking the
  // room left; a tap plays, touch and hold selects.
  const phone = usePhoneLayout()
  const hold = useHold()
  const list = phone && listView
  // The artwork: always there on wide screens, a choice in Columns on phones; always first.
  const art = phone ? !list && !!layout.art : true
  const rowH = phone ? PHONE_ROW : ROW
  // Phones: the title takes what the other columns leave. With a few columns it may get narrow so
  // they all fit; with more the table is wider than the screen anyway and scrolls sideways.
  const visible = table.getVisibleLeafColumns()
  const titleMin = visible.length > 3 ? (layout.widths.title ?? 180) : 112
  const titleOn = visible.some((c) => c.id === 'title')
  const phoneWidth =
    width - (titleOn ? (table.getColumn('title')?.getSize() ?? 0) - titleMin : 0) + 24 + (art ? ART : 0)
  const colStyle = (id: string, size: number) =>
    phone && id === 'title' ? { minWidth: titleMin } : { width: size }

  const virtual = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: 16,
  })
  useEffect(() => virtual.measure(), [rowH, virtual])
  const windowItems = virtual.getVirtualItems()
  const pageNums = [...new Set(windowItems.map((v) => Math.floor(v.index / PAGE)))].filter((p) => p > 0)
  const pages = useQueries({ queries: pageNums.map(pageQuery) })
  const loaded = new Map<number, TrackRow[]>()
  if (first.data) loaded.set(0, first.data.items)
  pageNums.forEach((p, i) => pages[i].data && loaded.set(p, pages[i].data.items))
  /** The row at an index if its page is loaded (in view now, or still cached). */
  const rowAt = (i: number): TrackRow | undefined => {
    const p = Math.floor(i / PAGE)
    const items = loaded.get(p) ?? qc.getQueryData<{ items: TrackRow[] }>(pageKey(p))?.items
    return items?.[i % PAGE]
  }

  function headerClick(id: string, e: MouseEvent) {
    if (!onSortChange) return
    const sort = query.sort ?? []
    const i = sortOf(id)
    if (e.shiftKey) {
      // Shift adds a column to the sort, flips it, then removes it.
      if (i < 0) onSortChange([...sort, { field: id, desc: false }])
      else if (!sort[i].desc) onSortChange(sort.map((s, j) => (j === i ? { ...s, desc: true } : s)))
      else onSortChange(sort.filter((_, j) => j !== i))
    } else {
      onSortChange([{ field: id, desc: i === 0 && sort.length === 1 ? !sort[0].desc : false }])
    }
  }

  /** Adds rows a to b, loading those that were never in view. */
  async function selectRange(a: number, b: number) {
    const mine = ranges.current
    const next = new Set(selected)
    try {
      for (let p = Math.floor(a / PAGE); p <= Math.floor(b / PAGE); p++) {
        const items = loaded.get(p) ?? (await qc.fetchQuery(pageQuery(p))).items
        items.forEach((r, i) => p * PAGE + i >= a && p * PAGE + i <= b && next.add(r.id))
      }
    } catch (err) {
      toast.error(`Couldn’t select those tracks: ${(err as Error).message}`)
      return
    }
    if (ranges.current === mine) onSelectedChange(next)
  }

  function select(index: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const row = rowAt(index)
    if (!row) return
    const toggle = e.ctrlKey || e.metaKey
    ranges.current++
    if (e.shiftKey && anchor != null) void selectRange(Math.min(anchor, index), Math.max(anchor, index))
    else if (toggle) {
      const next = new Set(selected)
      if (next.has(row.id)) next.delete(row.id)
      else next.add(row.id)
      onSelectedChange(next)
      setAnchor(index)
    } else {
      onSelectedChange(new Set())
      setAnchor(index)
    }
    setActive(index)
    focusedTrack.set(row.id)
  }

  const toggle = (index: number) => select(index, { shiftKey: false, ctrlKey: true, metaKey: false })

  function moveTo(index: number) {
    const i = Math.max(0, Math.min(count - 1, index))
    setActive(i)
    const r = rowAt(i)
    if (r) focusedTrack.set(r.id)
    virtual.scrollToIndex(i)
    requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`)?.focus())
  }

  function onKeyDown(e: KeyboardEvent) {
    const pageRows = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / ROW) - 1)
    const keys: Record<string, () => void> = {
      ArrowDown: () => moveTo(active + 1),
      ArrowUp: () => moveTo(active - 1),
      PageDown: () => moveTo(active + pageRows),
      PageUp: () => moveTo(active - pageRows),
      Home: () => moveTo(0),
      End: () => moveTo(count - 1),
      Enter: () => {
        const r = rowAt(active)
        if (r) navigate(`/tracks/${r.id}`)
      },
      ' ': () => select(active, { shiftKey: e.shiftKey, ctrlKey: true, metaKey: false }),
    }
    const run = keys[e.key]
    if (!run) return
    e.preventDefault()
    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const next = active + (e.key === 'ArrowDown' ? 1 : -1)
      if (anchor == null) setAnchor(active)
      select(Math.max(0, Math.min(count - 1, next)), { shiftKey: true, ctrlKey: false, metaKey: false })
      moveTo(next)
      return
    }
    run()
  }

  if (first.isError)
    return <p className="p-6 text-muted-foreground">Couldn’t load tracks: {first.error.message}</p>

  const menuTargets = menuRow && selected.has(menuRow.id) ? [...selected] : menuRow ? [menuRow.id] : []

  // shortcut: playback only sees rows already loaded (pages in view or cached); fetch the rest
  // by query once queues of more than a few thousand tracks are needed.
  /** Play the loaded rows around `index`, starting at it. */
  function playFrom(index: number) {
    if (!rowAt(index)) return
    let lo = index
    let hi = index
    while (lo > 0 && index - lo < 2000 && rowAt(lo - 1)) lo--
    while (hi < count - 1 && hi - index < 2000 && rowAt(hi + 1)) hi++
    const rows: TrackRow[] = []
    for (let i = lo; i <= hi; i++) rows.push(rowAt(i) as TrackRow)
    void player.playTracks(rows.map(playable), index - lo)
  }
  /** These tracks (the menu's) as rows, in table order. */
  function targetRows(ids = menuTargets): TrackRow[] {
    const want = new Set(ids)
    const seen = new Set<number>()
    const out: TrackRow[] = []
    for (const [, d] of qc.getQueriesData<{ items: TrackRow[] }>({ queryKey: ['track-query', query] }))
      for (const r of d?.items ?? [])
        if (want.has(r.id) && !seen.has(r.id)) {
          seen.add(r.id)
          out.push(r)
        }
    return out
  }
  const go = (path: string) => void navigate(path)
  /** The phone's menu for the selected tracks. */
  function selectionActions(): Actions {
    const ids = [...selected]
    const rows = () => targetRows(ids).map(playable)
    return {
      item: [
        { label: 'Play', Icon: Play, onSelect: () => void player.playTracks(rows()) },
        { label: 'Play next', Icon: ListStart, onSelect: () => player.playNext(rows()) },
        { label: 'Add to queue', Icon: ListEnd, onSelect: () => player.add(rows()) },
      ],
      ...trackActions(ids, ids.length === 1 ? targetRows(ids)[0] : null, go),
    }
  }
  function playMenu() {
    if (menuTargets.length === 1) playFrom(active)
    else void player.playTracks(targetRows().map(playable))
  }

  return (
    <>
      {phone && selected.size > 0 && (
        <PhoneSelectionBar
          count={plural(selected.size, 'track')}
          actions={selectionActions}
          onClear={() => onSelectedChange(new Set())}
        />
      )}
      {/* contain:strict: the box never grows with its rows, so the virtualiser only renders what fits. */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto [contain:strict]"
        data-testid="tracks-scroll"
      >
        <ContextMenu onOpenChange={(open) => !open && setMenuRow(null)}>
          <ContextMenuTrigger asChild>
            <table
              aria-label={label}
              aria-rowcount={count + 1}
              className="grid text-sm"
              style={{ width: list ? '100%' : phone ? phoneWidth : width + ART + 28, minWidth: '100%' }}
            >
              <thead
                className={cn(
                  // A raised card, like the album page's header. It lines up with the rows, which keep
                  // 4px for the selection mark.
                  'sticky top-0 z-10 mx-3 mt-1 mb-2 grid bg-surface-raised pl-1 font-semibold [clip-path:inset(0_round_8px)] lg:mb-1 lg:bg-accent',
                  list && 'hidden',
                )}
              >
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id} className="flex" aria-rowindex={1}>
                    {art && (
                      <th scope="col" className="shrink-0" style={{ width: ART }}>
                        <span className="sr-only">Artwork</span>
                      </th>
                    )}
                    {hg.headers.map((h) => {
                      const meta = h.column.columnDef.meta as ColumnMeta
                      const i = sortOf(h.column.id)
                      const sort = i >= 0 ? query.sort?.[i] : undefined
                      return (
                        <th
                          key={h.id}
                          scope="col"
                          aria-sort={sort ? (sort.desc ? 'descending' : 'ascending') : undefined}
                          className={cn(
                            'relative flex shrink-0 items-center text-left text-[13px] font-semibold text-foreground',
                            phone && h.column.id === 'title' && 'flex-1',
                          )}
                          style={colStyle(h.column.id, h.getSize())}
                        >
                          <button
                            type="button"
                            onClick={(e) => headerClick(h.column.id, e)}
                            disabled={!onSortChange}
                            className={cn(
                              'flex h-9 min-w-0 flex-1 items-center gap-1 px-2 hover:underline',
                              meta.align === 'right' && 'justify-end',
                              sort && 'font-bold',
                            )}
                            aria-label={`Sort by ${meta.label}`}
                            title="Sort. Shift-click to sort by several columns."
                          >
                            <span className="truncate">{meta.label}</span>
                            {sort &&
                              (sort.desc ? (
                                <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
                              ) : (
                                <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
                              ))}
                            {sort && (query.sort?.length ?? 0) > 1 && (
                              <span className="font-mono text-[11px]" aria-hidden="true">
                                {i + 1}
                              </span>
                            )}
                          </button>
                          {onColumnFiltersChange && (
                            <ColumnMenu
                              field={h.column.id}
                              label={meta.label}
                              sort={sort ? (sort.desc ? 'desc' : 'asc') : null}
                              onSort={
                                onSortChange &&
                                ((dir) =>
                                  onSortChange(
                                    dir
                                      ? [{ field: h.column.id, desc: dir === 'desc' }]
                                      : (query.sort ?? []).filter((x) => x.field !== h.column.id),
                                  ))
                              }
                              filter={columnFilters[h.column.id]}
                              onFilter={(f) => {
                                const rest = Object.fromEntries(
                                  Object.entries(columnFilters).filter(([k]) => k !== h.column.id),
                                )
                                onColumnFiltersChange(f ? { ...rest, [h.column.id]: f } : rest)
                              }}
                              values={(search) =>
                                columnValues(valuesQuery?.(h.column.id) ?? query, h.column.id, search)
                              }
                              valuesKey={['column-values', h.column.id, valuesQuery?.(h.column.id) ?? query]}
                              format={(v) => formatValue(h.column.id, v)}
                              replaceTarget={{ query }}
                            />
                          )}
                          <span className="w-1.5 shrink-0" aria-hidden="true" />
                          {onLayoutChange && (
                            <div
                              role="separator"
                              aria-orientation="vertical"
                              aria-label={`Resize ${meta.label}`}
                              onMouseDown={h.getResizeHandler()}
                              onTouchStart={h.getResizeHandler()}
                              onDoubleClick={() => h.column.resetSize()}
                              className={cn(
                                'absolute top-1.5 right-0 bottom-1.5 w-1.5 cursor-col-resize touch-none rounded-full hover:bg-primary',
                                h.column.getIsResizing() && 'bg-primary',
                              )}
                            />
                          )}
                        </th>
                      )
                    })}
                  </tr>
                ))}
              </thead>
              <tbody
                className="relative grid"
                style={{ height: virtual.getTotalSize() }}
                onKeyDown={onKeyDown}
              >
                {windowItems.map((v) => {
                  const t = rowAt(v.index)
                  const isSelected = !!t && selected.has(t.id)
                  const held = hold(() => !isSelected && toggle(v.index))
                  return (
                    <tr
                      key={v.key}
                      data-track-row=""
                      data-index={v.index}
                      aria-rowindex={v.index + 2}
                      aria-selected={isSelected || undefined}
                      tabIndex={v.index === active ? 0 : -1}
                      // Phones: a tap plays, or with tracks selected adds or removes this one.
                      onClick={(e) => {
                        flash(e.currentTarget)
                        if (!phone || e.ctrlKey || e.metaKey || e.shiftKey) select(v.index, e)
                        else if (selected.size) toggle(v.index)
                        else playFrom(v.index)
                      }}
                      {...held}
                      onDoubleClick={() => playFrom(v.index)}
                      onContextMenu={(e) => {
                        held.onContextMenu(e)
                        if (!t || e.defaultPrevented) return
                        setMenuRow(t)
                        setActive(v.index)
                        focusedTrack.set(t.id)
                      }}
                      onFocus={() => setActive(v.index)}
                      className={cn(
                        // Each row is a card of its own.
                        'absolute mx-3 flex w-[calc(100%-1.5rem)] cursor-default items-center bg-surface outline-none select-none [clip-path:inset(0_round_8px)] active:bg-accent lg:bg-surface-raised',
                        'border-l-4 border-l-transparent hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset',
                        // Plain bg-accent as well: it is what brightens the row's grey text (index.css).
                        !phone && t && focused === t.id && !isSelected && 'bg-accent lg:bg-accent',
                        isSelected &&
                          'border-l-primary bg-accent lg:bg-primary/15 lg:hover:bg-primary/20 max-lg:shadow-[inset_4px_0_0_var(--krill-accent)]',
                      )}
                      // translate, not transform: the press flash's scale then leaves the row in place.
                      style={{ height: rowH - (phone ? 8 : 4), translate: `0 ${v.start}px` }}
                    >
                      {t && list ? (
                        <>
                          <td className="flex min-w-0 flex-1 flex-col justify-center px-3">
                            <span className="truncate font-semibold">{t.title ?? t.file_name}</span>
                            <span className="truncate text-[13px] text-muted-foreground">
                              {[t.artist, t.album].filter(Boolean).join(' · ') || 'Unknown artist'}
                            </span>
                          </td>
                          <td className="shrink-0 px-3 font-mono text-[12px] text-muted-foreground">
                            {formatDuration(t.duration)}
                          </td>
                        </>
                      ) : t ? (
                        <>
                          {art && (
                            <td className="flex shrink-0 items-center pl-1.5" style={{ width: ART }}>
                              <TrackArt track={t} className={phone ? 'size-10' : undefined} />
                            </td>
                          )}
                          {visible.map((col) => {
                            const meta = col.columnDef.meta as ColumnMeta
                            return (
                              <td
                                key={col.id}
                                className={cn(
                                  'shrink-0 truncate px-2 text-muted-foreground',
                                  meta.mono && 'font-mono text-[12px]',
                                  meta.align === 'right' && 'text-right',
                                  phone && col.id === 'title' && 'flex-1 text-[15px] text-foreground',
                                )}
                                style={colStyle(col.id, col.getSize())}
                              >
                                {cellContent(col.columnDef, t)}
                              </td>
                            )
                          })}
                        </>
                      ) : (
                        <td className="flex-1 px-2">
                          <span
                            className="block h-3 w-2/5 rounded-full bg-surface-raised"
                            aria-label="Loading"
                          />
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem disabled={!menuTargets.length} onSelect={playMenu}>
              <Play aria-hidden="true" /> Play
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!menuTargets.length}
              onSelect={() => player.playNext(targetRows().map(playable))}
            >
              <ListStart aria-hidden="true" /> Play next
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!menuTargets.length}
              onSelect={() => player.add(targetRows().map(playable))}
            >
              <ListEnd aria-hidden="true" /> Add to queue
            </ContextMenuItem>
            {menuTargets.length > 0 && (
              <>
                <ContextMenuSeparator />
                <ActionMenuItems as="context" actions={trackActions(menuTargets, menuRow, go)} />
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
        {first.isPending && <p className="p-6 text-muted-foreground">Loading tracks…</p>}
        {first.isSuccess && count === 0 && <p className="p-6 text-muted-foreground">No tracks match.</p>}
      </div>
    </>
  )
}
