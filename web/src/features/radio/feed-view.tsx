import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookmarkCheck, BookmarkPlus, ExternalLink, Link2, RefreshCw } from 'lucide-react'
import { useDeferredValue, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { CoverGrid, text, type GridDisplay, type GridField } from '@/features/browse/cover-grid'
import { BrowseHeader, LoadMore, Notice } from '@/features/browse/parts'
import { RemoteCover } from '@/features/browse/remote-cover'
import { FilterButton, GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { waitForJob, type FilterGroup } from '@/features/library/api'
import { formatDuration } from '@/features/library/format'
import { copyLink, day, pill } from '@/features/radio/mix-parts'
import {
  feedInfo,
  listFeed,
  refreshFeed,
  saveFeedItem,
  type FeedFilters,
  type FeedItem,
} from '@/features/radio/soundcloud-api'
import { FollowsButton, FollowsManager } from '@/features/radio/soundcloud-settings'
import type { Actions } from '@/features/shell/item-actions'
import { useSearchParamText } from '@/features/shell/page-toolbar'
import { cleanGroup, type FilterField } from '@/features/tracks/filter-builder'
import { useFirstPageOnLeave } from '@/lib/infinite'
import { createStoredValue } from '@/lib/store'

const count = (n: number | null | undefined, what: string) =>
  n == null ? null : `${n.toLocaleString()} ${what}`

export const FEED_FIELDS: GridField<FeedItem>[] = [
  { id: 'title', label: 'Title', value: (x) => x.title },
  { id: 'account', label: 'Account', value: (x) => x.account },
  { id: 'uploaded', label: 'Uploaded', value: (x) => (x.uploaded_at ? day(x.uploaded_at) : null) },
  {
    id: 'duration',
    label: 'Length',
    value: (x) => (x.duration_ms ? formatDuration(x.duration_ms / 1000) : null),
  },
  { id: 'genre', label: 'Genre', value: (x) => x.genre ?? null },
  { id: 'tags', label: 'Tags', value: (x) => x.tags.join(', ') || null },
  { id: 'plays', label: 'Plays', value: (x) => count(x.playback_count, 'plays') },
  { id: 'likes', label: 'Likes', value: (x) => count(x.likes_count, 'likes') },
  { id: 'saved', label: 'Saved', value: (x) => (x.mix_id ? 'Saved' : null) },
]
export const feedDisplay = createStoredValue<GridDisplay>('krill.feedGrid.v1', {
  size: 160,
  gap: 16,
  order: FEED_FIELDS.map((f) => f.id),
  fields: {
    title: text('l', true),
    account: text('m'),
    uploaded: text('m'),
    duration: pill('br'),
    saved: pill('tl'),
  },
})

const SORTS: { id: NonNullable<FeedFilters['sort']>; label: string }[] = [
  { id: 'date', label: 'Upload date' },
  { id: 'title', label: 'Title' },
  { id: 'account', label: 'Account' },
  { id: 'duration', label: 'Length' },
]
const FEED_FILTERS: FilterField[] = [
  { id: 'title', label: 'Title', kind: 'text' },
  { id: 'account', label: 'Account', kind: 'text' },
  { id: 'genre', label: 'Genre', kind: 'text' },
  { id: 'tags', label: 'Tags', kind: 'text' },
  { id: 'description', label: 'Description', kind: 'text' },
  { id: 'saved', label: 'Saved', kind: 'bool' },
  { id: 'uploaded', label: 'Uploaded', kind: 'date' },
  { id: 'duration', label: 'Length (seconds)', kind: 'number' },
  { id: 'plays', label: 'Plays', kind: 'number' },
  { id: 'likes', label: 'Likes', kind: 'number' },
]

/** The Mixes tab's Feed: new uploads of the SoundCloud accounts you follow, in the Albums grid.
 * A cover opens SoundCloud's page; Krill never plays SoundCloud itself. */
export function FeedView({ switcher }: { switcher: ReactNode }) {
  const qc = useQueryClient()
  const [refreshing, setRefreshing] = useState(false)
  const [follows, setFollows] = useState(false)
  const info = useQuery({
    queryKey: ['soundcloud', 'feed', 'info'],
    queryFn: feedInfo,
    // A refresh started elsewhere (a new follow, the schedule, another tab): check back until it ends.
    refetchInterval: (q) => (q.state.data?.refreshing && !refreshing ? 3000 : false),
  })
  const [f, setF] = useState<{ q?: string; group?: FilterGroup }>({})
  useSearchParamText((q) => setF({ q }))
  const [order, setOrder] = useState<{ sort: FeedFilters['sort']; desc: boolean }>({
    sort: 'date',
    desc: true,
  })
  const rules = f.group && cleanGroup(f.group)
  const filters: FeedFilters = useDeferredValue({
    ...(f.q && { q: f.q }),
    ...(rules && { filter: JSON.stringify(rules) }),
    ...order,
  })
  const i = info.data
  const queryKey = ['soundcloud', 'feed', 'list', filters, i?.refreshed_at, i?.total]
  useFirstPageOnLeave(queryKey)
  const list = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => listFeed(filters, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset ?? undefined,
    enabled: !!i?.total,
  })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const total = list.data?.pages[0]?.total ?? 0
  const busy = refreshing || !!i?.refreshing

  const save = useMutation({
    mutationFn: (x: FeedItem) => saveFeedItem(x.id),
    onSuccess: (m) => {
      toast.success(`Saved “${m.title}” to Saved mixes`)
      void qc.invalidateQueries({ queryKey: ['mixes'] })
      void qc.invalidateQueries({ queryKey: ['soundcloud', 'feed'] })
    },
    onError: (e) => toast.error(e.message),
  })

  async function refresh() {
    setRefreshing(true)
    try {
      const job = await waitForJob((await refreshFeed()).id, 1500)
      const r = job.result as { uploads?: number; notes?: string[] } | null
      toast.success(`${r?.uploads ?? 0} uploads in the feed.`)
      for (const n of r?.notes ?? []) toast.message(n)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRefreshing(false)
      await qc.invalidateQueries({ queryKey: ['soundcloud'] })
    }
  }

  const actions = (x: FeedItem): Actions => ({
    item: [
      { label: 'Open on SoundCloud', Icon: ExternalLink, href: x.permalink_url },
      x.mix_id
        ? { label: 'In Saved mixes', Icon: BookmarkCheck, disabled: true }
        : { label: 'Save to Saved mixes', Icon: BookmarkPlus, onSelect: () => save.mutate(x) },
      { label: 'Copy link', Icon: Link2, onSelect: () => void copyLink(x.permalink_url) },
    ],
  })

  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Mixes</span>}
        switcher={switcher}
        actions={
          i?.configured && (
            <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={busy}>
              <RefreshCw className={busy ? 'animate-spin' : undefined} aria-hidden="true" />
              {busy ? 'Refreshing…' : 'Refresh'}
            </Button>
          )
        }
        extra={i?.configured && <FollowsButton open={follows} onOpenChange={setFollows} />}
        search={{
          value: f.q ?? '',
          onChange: (q) => setF((old) => ({ ...old, q })),
          label: 'Search the feed',
        }}
        grid={
          <GridFieldsButton
            store={feedDisplay}
            fields={FEED_FIELDS}
            label="Grid options"
            what="upload"
            sizeLabel="Cover size"
          />
        }
        filter={
          <FilterButton
            what="uploads"
            fields={FEED_FILTERS}
            group={f.group ?? { op: 'and', rules: [] }}
            onChange={(group) => setF((old) => ({ ...old, group }))}
          />
        }
        sort={
          <SortButton
            fields={SORTS}
            field={order.sort ?? 'date'}
            desc={order.desc}
            onChange={(sort, desc) => setOrder({ sort, desc })}
            what="uploads"
          />
        }
      />
      {info.isPending ? (
        <Notice title="Loading…" />
      ) : info.isError ? (
        <Notice title="Couldn’t load the feed">{info.error.message}</Notice>
      ) : !i?.configured ? (
        <Notice title="Connect SoundCloud">
          The Feed shows new uploads of SoundCloud accounts you follow. Add your SoundCloud app’s client ID
          and secret in{' '}
          <Link to="/settings#soundcloud" className="font-semibold underline">
            Settings › Apps and Services › SoundCloud
          </Link>
          .
        </Notice>
      ) : i.accounts.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="mx-auto flex max-w-lg flex-col gap-3">
            <h2 className="text-lg font-bold">Follow a SoundCloud Account</h2>
            <p className="text-muted-foreground">
              Add DJs, labels and radio shows by their SoundCloud address or username. Their new uploads show
              here.
            </p>
            <FollowsManager />
          </div>
        </div>
      ) : i.total === 0 ? (
        <Notice title={busy ? 'Reading uploads…' : 'Nothing here yet'}>
          {busy ? (
            'Krill is reading the uploads of the accounts you follow.'
          ) : (
            <>
              Refresh to read the uploads of the accounts you follow.{' '}
              <Button size="sm" variant="outline" className="mt-3" onClick={() => void refresh()}>
                <RefreshCw aria-hidden="true" /> Refresh
              </Button>
            </>
          )}
        </Notice>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <p className="mb-4 text-[13px] text-muted-foreground" aria-live="polite">
            {list.isSuccess && `${total} of ${i.total} uploads`}
            {i.refreshed_at && ` · updated ${new Date(i.refreshed_at).toLocaleString()}`}
            {i.notes.map((n) => (
              <span key={n} className="block">
                {n}
              </span>
            ))}
          </p>
          {list.isError ? (
            <p role="alert">{list.error.message}</p>
          ) : list.isSuccess && items.length === 0 ? (
            <p className="text-muted-foreground">No upload matches these filters.</p>
          ) : (
            <CoverGrid
              items={items}
              fields={FEED_FIELDS}
              store={feedDisplay}
              label="Feed"
              href={(x) => x.permalink_url}
              external
              actions={actions}
              picture={(x, _size, className) => <RemoteCover url={x.artwork_url} className={className} />}
            />
          )}
          {list.hasNextPage && (
            <LoadMore next={() => list.fetchNextPage()} loading={list.isFetchingNextPage} />
          )}
        </div>
      )}
    </>
  )
}
