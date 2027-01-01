import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpNarrowWide,
  Rows3,
  Table2,
  Wand2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { BrowseHeader } from '@/features/browse/parts'
import { FilterButton } from '@/features/browse/view-controls'
import { useDownloadedOnly } from '@/features/downloads/filter'
import { type FilterGroup, type SortKey, type TrackQuery } from '@/features/library/api'
import { useIssuesOnly } from '@/features/library/flags'
import { plural } from '@/features/library/format'
import {
  COLUMNS,
  ColumnChooser,
  DEFAULT_LAYOUT,
  PHONE_TRACK_COLUMNS_KEY,
  PHONE_TRACK_LAYOUT,
  TRACK_COLUMNS_KEY,
  columnLabel,
  useColumnLayout,
  withVirtual,
} from '@/features/tracks/columns'
import { useVirtualTags, virtualId } from '@/features/tracks/virtual-tags'
import { usePhoneLayout } from '@/lib/phone'
import { createStoredValue } from '@/lib/store'
import { mayDelete, mayEdit } from '@/lib/profile'
import { withColumnFilters, type ColumnFilters } from '@/features/tracks/column-filter'
import { cleanGroup } from '@/features/tracks/filter-builder'
import { TracksTable } from '@/features/tracks/tracks-table'
import type { Target } from '@/features/plans/api'
import { planDialog } from '@/features/plans/store'
import { addToPlaylist } from '@/features/playlists/add-dialog'
import { useDebounced } from '@/lib/debounced'
import { topBarNote } from '@/features/shell/top-bar-note'
import { ViewControl } from '@/features/shell/view-menu'

/** Phones: rows of title over artist and album, or the table of columns. */
const phoneView = createStoredValue<'list' | 'table'>('krill.tracksView', 'list')

const SORTABLE = COLUMNS.map((c) => c.id as string)

export function TracksPage() {
  const [params] = useSearchParams()
  const phone = usePhoneLayout()
  const view = phoneView.use()
  const list = phone && view === 'list'
  const virtual = useVirtualTags()
  const defaults = withVirtual(phone ? PHONE_TRACK_LAYOUT : DEFAULT_LAYOUT, virtual, phone)
  const [layout, setLayout] = useColumnLayout(phone ? PHONE_TRACK_COLUMNS_KEY : TRACK_COLUMNS_KEY, defaults)

  const [search, setSearch] = useState('')
  const [group, setGroup] = useState<FilterGroup>({ op: 'and', rules: [] })
  const [sort, setSort] = useState<SortKey[]>([])
  const [columnFilters, setColumnFilters] = useState<ColumnFilters>({})
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [total, setTotal] = useState<number | null>(null)

  // A view sent by the assistant: ?view={"query":…,"select":[ids]} (client-side only).
  const viewParam = params.get('view')
  const [loadedView, setLoadedView] = useState<string | null>(null)
  if (viewParam && loadedView !== viewParam) {
    setLoadedView(viewParam)
    try {
      const v = JSON.parse(viewParam) as { query?: TrackQuery; select?: number[] }
      if (v.query) {
        setColumnFilters({})
        setGroup(v.query.filter ?? { op: 'and', rules: [] })
        setSort(v.query.sort ?? [])
        setSearch(v.query.q ?? '')
      }
      if (v.select?.length) {
        setSelected(new Set(v.select))
      }
    } catch {
      // not a view: ignore it
    }
  }

  const q = useDebounced(search.trim())
  const only = useDownloadedOnly('tracks')
  const flagged = useIssuesOnly('tracks')
  const filter = flagged.add(only.add(cleanGroup(group)))
  // Column filters (the ▾ in each header) add to the filter builder's rules.
  const query: TrackQuery = { filter: withColumnFilters(filter, columnFilters), q: q || null, sort }
  const valuesQuery = (field: string): TrackQuery => ({
    filter: withColumnFilters(filter, columnFilters, field),
    q: q || null,
  })
  const columnFilterCount = Object.keys(columnFilters).length
  const onTotal = useCallback((n: number | null) => setTotal(n), [])
  // Phones: the count sits beside krill in the top row.
  const note = phone && total != null ? total.toLocaleString() : null
  useEffect(() => {
    topBarNote.set(note)
    return () => topBarNote.set(null)
  }, [note])

  return (
    <>
      <BrowseHeader
        title={total != null ? `Tracks, ${plural(total, 'track')}` : 'Tracks'}
        switcher={
          phone && (
            <Segmented
              label="View"
              size="sm"
              phoneIcons
              options={[
                { value: 'list', label: 'List', icon: <Rows3 aria-hidden="true" /> },
                { value: 'table', label: 'Table', icon: <Table2 aria-hidden="true" /> },
              ]}
              value={view}
              onChange={(v) => phoneView.set(v)}
            />
          )
        }
        actions={
          <>
            {/* Phones show both elsewhere: the selection's own bar, the top row's count. */}
            {selected.size > 0 ? (
              <span className="text-[13px] font-semibold max-lg:hidden" role="status">
                {plural(selected.size, 'track')} selected
              </span>
            ) : (
              // The header shows the wordmark, so the count sits here; the page's (screen-reader)
              // heading already says it.
              total != null && (
                <span
                  className="font-mono text-[13px] whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                  aria-hidden="true"
                >
                  {plural(total, 'track')}
                </span>
              )
            )}
            {columnFilterCount > 0 && (
              <Button variant="outline" size="sm" onClick={() => setColumnFilters({})}>
                <X aria-hidden="true" /> Clear column filters ({columnFilterCount})
              </Button>
            )}
          </>
        }
        search={{ value: search, onChange: setSearch, label: 'Search tracks' }}
        extra={
          mayEdit() && (
            <ChangeMenu
              target={selected.size ? { track_ids: [...selected] } : { query }}
              label={
                selected.size
                  ? plural(selected.size, 'selected track')
                  : `All ${total != null ? plural(total, 'matching track') : 'matching tracks'}`
              }
            />
          )
        }
        grid={
          !list && (
            <ColumnChooser layout={layout} onChange={setLayout} defaults={defaults} phone={phone} virtual />
          )
        }
        filter={
          <FilterButton group={group} onChange={setGroup} what="tracks" downloaded={only} issues={flagged} />
        }
        sort={<SortMenu sort={sort} onChange={setSort} />}
      />
      <TracksTable
        label="Tracks"
        virtualTags={virtual}
        list={list}
        query={query}
        layout={layout}
        onLayoutChange={setLayout}
        onSortChange={setSort}
        selected={selected}
        onSelectedChange={setSelected}
        onTotal={onTotal}
        columnFilters={columnFilters}
        onColumnFiltersChange={setColumnFilters}
        valuesQuery={valuesQuery}
      />
    </>
  )
}

export function SortMenu({
  sort,
  onChange,
  random = false,
}: {
  sort: SortKey[]
  onChange: (s: SortKey[]) => void
  /** Offer a random order, which the server makes anew every day (smart playlists). */
  random?: boolean
}) {
  const sortable = [...SORTABLE, ...useVirtualTags().map(virtualId)]
  const first = sort[0]
  const shuffled = first?.field === 'random'
  const label = first
    ? `${shuffled ? 'Random' : columnLabel(first.field)}${sort.length > 1 ? ` +${sort.length - 1}` : ''}`
    : 'Artist'
  return (
    <ViewControl
      id="sort"
      Icon={first?.desc ? ArrowDownWideNarrow : ArrowUpNarrowWide}
      label="Sort"
      name={`Sort: ${label}${first?.desc ? ', descending' : ''}`}
      detail={label}
    >
      {(trigger, panel) => (
        <DropdownMenu {...panel.root}>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-96 overflow-y-auto" {...panel.content}>
            <DropdownMenuLabel>Sort By (shift-click headers to add columns)</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={first?.field ?? ''}
              onValueChange={(field) =>
                onChange([{ field, desc: first?.field === field ? first.desc : false }])
              }
            >
              <DropdownMenuRadioItem value="">Artist, album, track (default)</DropdownMenuRadioItem>
              {random && <DropdownMenuRadioItem value="random">Random, new every day</DropdownMenuRadioItem>}
              {sortable.map((id) => (
                <DropdownMenuRadioItem key={id} value={id}>
                  {columnLabel(id)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!first || shuffled}
              onSelect={() => onChange(sort.map((s, i) => (i === 0 ? { ...s, desc: !s.desc } : s)))}
            >
              {first?.desc ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
              {first?.desc ? 'Ascending' : 'Descending'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </ViewControl>
  )
}

/** Bulk changes for the selection, or for every track the filter matches. */
function ChangeMenu({ target, label }: { target: Target; label: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon-sm" aria-label="Change" title="Change tags and files">
          <Wand2 aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="max-w-64 truncate">{label}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {'track_ids' in target && (
          <>
            <DropdownMenuItem onSelect={() => addToPlaylist.open(target, label)}>
              Add to playlist…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => planDialog.open({ kind: 'batch', target, label })}>
          Batch edit tags…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => planDialog.open({ kind: 'art', target, label })}>
          Cover art…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => planDialog.open({ kind: 'organise', target, label })}>
          Organise files…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => planDialog.open({ kind: 'convert', target, label })}>
          Convert files…
        </DropdownMenuItem>
        {mayDelete() && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => planDialog.open({ kind: 'delete', target, label })}>
              Delete files…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
