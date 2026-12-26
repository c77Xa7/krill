import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  CoverGrid,
  text,
  type Corner,
  type FieldStyle,
  type GridDisplay,
  type GridField,
} from '@/features/browse/cover-grid'
import { BrowseHeader, LoadMore, Notice } from '@/features/browse/parts'
import { RemoteCover } from '@/features/browse/remote-cover'
import { FilterPopover, GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { waitForJob } from '@/features/library/api'
import { plural } from '@/features/library/format'
import {
  KINDS,
  SOURCES,
  listReleases,
  refreshReleases,
  releasesInfo,
  type Release,
  type ReleaseFilters,
} from '@/features/releases/api'
import { useLocal } from '@/lib/connection'
import { useFirstPageOnLeave } from '@/lib/infinite'
import { createStoredValue } from '@/lib/store'
import { useSearchParamText } from '@/features/shell/page-toolbar'

const day = (iso: string, year = true) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(year ? { year: 'numeric' } : {}),
  })

const SORTS: { id: 'date' | 'artist' | 'title'; label: string }[] = [
  { id: 'date', label: 'Release date' },
  { id: 'artist', label: 'Artist' },
  { id: 'title', label: 'Title' },
]

const ROW = 'flex items-center justify-between gap-3'

const isUpcoming = (r: Release) => new Date(`${r.release_date}T00:00:00`) > new Date()

export const RELEASE_FIELDS: GridField<Release>[] = [
  { id: 'title', label: 'Title', value: (r) => r.title },
  { id: 'artist', label: 'Artist', value: (r) => r.artist },
  {
    id: 'release_date',
    label: 'Released date',
    value: (r) => (isUpcoming(r) ? `Out ${day(r.release_date, false)}` : day(r.release_date, false)),
  },
  { id: 'released', label: 'Released (full date)', value: (r) => `Released ${day(r.release_date)}` },
  { id: 'in_library', label: 'In library', value: (r) => (r.in_library ? 'In library' : null) },
  {
    id: 'kind',
    label: 'Type',
    value: (r) => (r.kind ? (KINDS[r.kind as keyof typeof KINDS] ?? r.kind) : null),
  },
  {
    id: 'track_count',
    label: 'Tracks',
    value: (r) => (r.track_count ? plural(r.track_count, 'track') : null),
  },
  { id: 'genre', label: 'Genre', value: (r) => r.genre ?? null },
  { id: 'label', label: 'Label', value: (r) => r.label ?? null },
  {
    id: 'sources',
    label: 'Sources',
    value: (r) =>
      r.sources.map((x) => SOURCES[x.source as keyof typeof SOURCES] ?? x.source).join(', ') || null,
  },
]
const pill = (corner: Corner): FieldStyle => ({
  place: 'pill',
  corner,
  bold: false,
  italic: false,
  font: 's',
})
export const releaseDisplay = createStoredValue<GridDisplay>('krill.releaseGrid.v1', {
  size: 176,
  gap: 20,
  order: RELEASE_FIELDS.map((f) => f.id),
  fields: {
    title: text('m', true),
    artist: text('m'),
    release_date: pill('tl'),
    in_library: pill('tr'),
    released: text('s'),
    kind: text('s'),
    track_count: text('s', false, true),
    genre: text('s', false, true),
    label: text('s'),
  },
})

/** Albums released within a month either side of today, from Deezer, Apple Music and
 * MusicBrainz (PROJECT.md decision 128). Refresh looks them up again as a job. */
export function ReleasesPage() {
  const qc = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const info = useQuery({
    queryKey: ['releases', 'info'],
    queryFn: releasesInfo,
    // A refresh started elsewhere (another tab or device): check back until it ends.
    refetchInterval: (q) => (q.state.data?.refreshing && !refreshing ? 5000 : false),
  })
  const [f, setF] = useState<Omit<ReleaseFilters, 'sort' | 'desc'>>({})
  useSearchParamText((q) => setF({ q }))
  const [order, setOrder] = useState<{ sort: ReleaseFilters['sort']; desc: boolean }>({
    sort: 'date',
    desc: true,
  })
  const set = (patch: Partial<ReleaseFilters>) => setF((old) => ({ ...old, ...patch }))
  // Filters set in the popover; the text search has its own button.
  const on = Object.entries(f).filter(([k, v]) => k !== 'q' && v !== undefined && v !== '' && v !== false)
  const filters = useDeferredValue({
    ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v !== false)),
    ...order,
  } as ReleaseFilters)
  const queryKey = ['releases', 'list', filters]
  useFirstPageOnLeave(queryKey)
  const list = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => listReleases(filters, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset ?? undefined,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const total = list.data?.pages[0]?.total ?? 0
  const busy = refreshing || !!info.data?.refreshing

  async function refresh() {
    setRefreshing(true)
    try {
      const job = await waitForJob((await refreshReleases()).id, 1500)
      const r = job.result as { releases?: number; notes?: string[] } | null
      toast.success(`${r?.releases ?? 0} new releases.`)
      for (const n of r?.notes ?? []) toast.message(n)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRefreshing(false)
      await qc.invalidateQueries({ queryKey: ['releases'] })
    }
  }

  const i = info.data
  const local = useLocal()

  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">New Releases</span>}
        actions={
          <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={busy}>
            <RefreshCw className={busy ? 'animate-spin' : undefined} aria-hidden="true" />
            {busy ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
        search={{ value: f.q ?? '', onChange: (q) => set({ q }), label: 'Search releases' }}
        grid={
          <GridFieldsButton
            store={releaseDisplay}
            fields={RELEASE_FIELDS}
            label="Grid options"
            what="release"
            sizeLabel="Cover size"
          />
        }
        filter={
          <FilterPopover what="releases" count={on.length} onClear={() => setF({ q: f.q })}>
            <div className="flex flex-col gap-3 text-[13px] font-semibold">
              {!local && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!f.in_library}
                    onChange={(e) => set({ in_library: e.target.checked })}
                  />
                  Artists in my library
                </label>
              )}
              <label className={ROW}>
                Genre
                <Select size="sm" value={f.genre ?? ''} onChange={(e) => set({ genre: e.target.value })}>
                  <option value="">All genres</option>
                  {i?.genres.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </Select>
              </label>
              <label className={ROW}>
                Type
                <Select
                  size="sm"
                  value={f.kind ?? ''}
                  onChange={(e) => set({ kind: (e.target.value || undefined) as ReleaseFilters['kind'] })}
                >
                  <option value="">All types</option>
                  {Object.entries(KINDS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </label>
              <label className={ROW}>
                Label
                <Input
                  size="sm"
                  value={f.label ?? ''}
                  onChange={(e) => set({ label: e.target.value })}
                  className="w-40"
                />
              </label>
              <label className={ROW}>
                Source
                <Select
                  size="sm"
                  value={f.source ?? ''}
                  onChange={(e) => set({ source: (e.target.value || undefined) as ReleaseFilters['source'] })}
                >
                  <option value="">All sources</option>
                  {Object.entries(SOURCES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </label>
              <label className={ROW}>
                Released from
                <Input
                  size="sm"
                  type="date"
                  min={i?.start}
                  max={i?.end}
                  value={f.start ?? ''}
                  onChange={(e) => set({ start: e.target.value })}
                  className="w-40"
                />
              </label>
              <label className={ROW}>
                Released until
                <Input
                  size="sm"
                  type="date"
                  min={i?.start}
                  max={i?.end}
                  value={f.end ?? ''}
                  onChange={(e) => set({ end: e.target.value })}
                  className="w-40"
                />
              </label>
            </div>
          </FilterPopover>
        }
        sort={
          <SortButton
            fields={SORTS}
            field={order.sort ?? 'date'}
            desc={order.desc}
            onChange={(sort, desc) => setOrder({ sort, desc })}
            what="releases"
          />
        }
      />
      {i && i.total === 0 ? (
        <Notice title={busy ? 'Looking up new releases…' : 'No new releases yet'}>
          {busy
            ? local
              ? 'Krill is asking Apple Music and MusicBrainz.'
              : 'Krill is asking Deezer, Apple Music and MusicBrainz about your artists. This can take ten minutes.'
            : `Refresh to find albums released between ${day(i.start)} and ${day(i.end)}, from ${local ? '' : 'Deezer, '}Apple Music and MusicBrainz.`}
        </Notice>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            {i && (
              <p className="mb-4 text-[13px] text-muted-foreground" aria-live="polite">
                {list.isSuccess && `${total} of ${i.total} releases · `}
                {day(i.start)} to {day(i.end)}
                {i.refreshed_at && ` · updated ${new Date(i.refreshed_at).toLocaleString()}`}
                {i.notes.map((n) => (
                  <span key={n} className="block">
                    {n}
                  </span>
                ))}
              </p>
            )}
            {list.isError ? (
              <p role="alert">{list.error.message}</p>
            ) : list.isSuccess && items.length === 0 ? (
              <p className="text-muted-foreground">No release matches these filters.</p>
            ) : (
              <CoverGrid
                items={items}
                fields={RELEASE_FIELDS}
                store={releaseDisplay}
                label="New Releases"
                href={(r) => r.sources[0]?.url ?? '#'}
                external
                actions={(r) => ({
                  search: r.sources.map((x) => ({
                    label: `Open in ${SOURCES[x.source as keyof typeof SOURCES] ?? x.source}`,
                    Icon: ExternalLink,
                    href: x.url,
                  })),
                })}
                picture={(r, _size, className) => <RemoteCover url={r.cover_url} className={className} />}
              />
            )}
            {list.hasNextPage && (
              <LoadMore next={() => list.fetchNextPage()} loading={list.isFetchingNextPage} />
            )}
          </div>
        </>
      )}
    </>
  )
}
