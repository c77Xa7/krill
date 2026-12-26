import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, ExternalLink, Link2, ListMusic, Pencil, Plus, Rss, Star, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { CoverGrid, text, type GridDisplay, type GridField } from '@/features/browse/cover-grid'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import { RemoteCover } from '@/features/browse/remote-cover'
import { GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { plural } from '@/features/library/format'
import { deleteMix, listMixes, updateMix, type Mix } from '@/features/radio/api'
import { collectionTools, matches, noFilter, type Filter } from '@/features/radio/collection'
import type { ListField } from '@/features/radio/filter'
import { FeedView } from '@/features/radio/feed-view'
import { sharedMix } from '@/features/radio/shared-mix'
import { feedInfo } from '@/features/radio/soundcloud-api'
import { copyLink, day, pill } from '@/features/radio/mix-parts'
import { MixDialog, formatTime } from '@/features/radio/mix-dialog'
import { useSearchParamText } from '@/features/shell/page-toolbar'
import type { Actions } from '@/features/shell/item-actions'
import { useUserSettings } from '@/features/tracks/columns'
import { createStoredValue } from '@/lib/store'
import { putUserSetting } from '@/lib/user-settings'

const SOURCES: Record<Mix['source'], string> = {
  soundcloud: 'SoundCloud',
  mixcloud: 'Mixcloud',
  youtube: 'YouTube',
  other: 'Web',
}

// --- the two views ------------------------------------------------------------------------

type View = 'saved' | 'feed'
const VIEW_KEY = 'ui.mixes.view'

/** The Mixes tab: your saved mixes, or the uploads of SoundCloud accounts you follow. /mixes
 * shows the view last chosen (kept per user); /mixes?view=feed and ?view=saved pick one. */
export function MixesPage() {
  const [params] = useSearchParams()
  const settings = useUserSettings()
  const shared = sharedMix.use()
  // Feed is there only once a SoundCloud app is set up in Settings.
  const sc = useQuery({ queryKey: ['soundcloud', 'feed', 'info'], queryFn: feedInfo })
  const asked = params.get('view')
  if ((!asked && settings.isPending) || sc.isPending) return null
  const hasFeed = sc.data?.configured ?? false
  const view: View = hasFeed && (asked ?? settings.data?.[VIEW_KEY]) === 'feed' ? 'feed' : 'saved'
  const switcher = hasFeed ? <ViewSwitch view={view} /> : undefined
  return (
    <>
      {view === 'feed' ? <FeedView switcher={switcher} /> : <SavedMixes switcher={switcher} />}
      {shared && (
        <MixDialog key={shared} open onOpenChange={(o) => !o && sharedMix.set(null)} shared={shared} />
      )}
    </>
  )
}

function ViewSwitch({ view }: { view: View }) {
  const qc = useQueryClient()
  const [, setParams] = useSearchParams()
  function choose(v: View) {
    setParams({ view: v })
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [VIEW_KEY]: v }))
    void putUserSetting(VIEW_KEY, v).catch(() => undefined)
  }
  // The same control as Radio's Cards and Map.
  return (
    <Segmented
      label="Mixes view"
      size="sm"
      phoneIcons
      options={[
        { value: 'saved', label: 'Saved', icon: <Bookmark aria-hidden="true" /> },
        { value: 'feed', label: 'Feed', icon: <Rss aria-hidden="true" /> },
      ]}
      value={view}
      onChange={choose}
    />
  )
}

// --- Saved --------------------------------------------------------------------------------

export const MIX_FIELDS: GridField<Mix>[] = [
  { id: 'title', label: 'Title', value: (m) => m.title },
  { id: 'artist', label: 'DJ', value: (m) => m.artist ?? null },
  { id: 'show', label: 'Show', value: (m) => m.show ?? null },
  { id: 'released', label: 'Released', value: (m) => (m.released ? day(m.released) : null) },
  { id: 'source', label: 'Site', value: (m) => SOURCES[m.source] },
  { id: 'genres', label: 'Genres', value: (m) => m.genres?.join(', ') || null },
  { id: 'mood', label: 'Mood', value: (m) => m.mood ?? null },
  { id: 'style', label: 'Style', value: (m) => m.style ?? null },
  { id: 'favourite', label: 'Favourite', value: (m) => (m.favourite ? '★' : null) },
  {
    id: 'tracks',
    label: 'Tracklist',
    value: (m) => (m.tracks?.length ? plural(m.tracks.length, 'track') : null),
  },
  { id: 'added', label: 'Date added', value: (m) => `Added ${day(m.created_at)}` },
]
export const mixDisplay = createStoredValue<GridDisplay>('krill.mixGrid.v1', {
  size: 160,
  gap: 16,
  order: MIX_FIELDS.map((f) => f.id),
  fields: {
    title: text('l', true),
    artist: text('m'),
    released: text('m'),
    source: pill('tr'),
    favourite: pill('tl'),
  },
})

const MIX_FILTERS: ListField<Mix>[] = [
  { id: 'title', label: 'Title', kind: 'text', value: (m) => m.title },
  { id: 'artist', label: 'DJ', kind: 'text', value: (m) => m.artist },
  { id: 'show', label: 'Show', kind: 'text', value: (m) => m.show },
  { id: 'genre', label: 'Genre', kind: 'text', value: (m) => m.genres },
  { id: 'mood', label: 'Mood', kind: 'text', value: (m) => m.mood },
  { id: 'style', label: 'Style', kind: 'text', value: (m) => m.style },
  { id: 'source', label: 'Site', kind: 'text', value: (m) => SOURCES[m.source] },
  { id: 'description', label: 'Description', kind: 'text', value: (m) => m.description },
  { id: 'favourite', label: 'Favourite', kind: 'bool', value: (m) => m.favourite },
  { id: 'tracks', label: 'Tracks listed', kind: 'number', value: (m) => m.tracks?.length ?? 0 },
  { id: 'released', label: 'Released', kind: 'date', value: (m) => m.released },
  { id: 'added', label: 'Added', kind: 'date', value: (m) => m.created_at },
]

type MixSort = 'added' | 'title' | 'artist' | 'released'
const MIX_SORTS: { id: MixSort; label: string }[] = [
  { id: 'added', label: 'Date added' },
  { id: 'title', label: 'Title' },
  { id: 'artist', label: 'DJ' },
  { id: 'released', label: 'Released' },
]
const sortStore = createStoredValue<{ field: MixSort; desc: boolean }>('krill.mixSort', {
  field: 'added',
  desc: true,
})

/** Mixes in the chosen order; ones without the value go last either way. */
export function sortMixes(mixes: Mix[], field: MixSort, desc: boolean): Mix[] {
  const key = (m: Mix) =>
    ({ added: m.created_at, title: m.title, artist: m.artist, released: m.released })[field]?.toLowerCase() ??
    null
  return [...mixes].sort((a, b) => {
    const x = key(a)
    const y = key(b)
    if (x === y) return b.id - a.id
    if (x === null) return 1
    if (y === null) return -1
    return (x < y ? -1 : 1) * (desc ? -1 : 1)
  })
}

function SavedMixes({ switcher }: { switcher: ReactNode }) {
  const qc = useQueryClient()
  const mixes = useQuery({ queryKey: ['mixes'], queryFn: listMixes })
  const [filter, setFilter] = useState<Filter>(noFilter)
  useSearchParamText((text) => setFilter({ ...noFilter, text }))
  const sort = sortStore.use()
  const [dialog, setDialog] = useState<{ mix?: Mix } | null>(null)
  const [tracklist, setTracklist] = useState<Mix | null>(null)
  const done = () => qc.invalidateQueries({ queryKey: ['mixes'] })
  const favourite = useMutation({
    mutationFn: (m: Mix) => updateMix(m.id, { ...m, favourite: !m.favourite }),
    onSuccess: done,
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: async (m: Mix) => {
      if (!confirm(`Delete the mix “${m.title}”?`)) return false
      await deleteMix(m.id)
      return true
    },
    onSuccess: (deleted) => {
      if (!deleted) return
      void done()
      void qc.invalidateQueries({ queryKey: ['soundcloud', 'feed'] })
    },
    onError: (e) => toast.error(e.message),
  })
  const shown = sortMixes(
    mixes.data?.filter((m) =>
      matches(
        filter,
        MIX_FILTERS,
        m,
        m.title,
        m.artist,
        m.show,
        m.mood,
        m.style,
        m.description,
        ...(m.genres ?? []),
        ...(m.tracks ?? []).flatMap((t) => [t.artist, t.title]),
      ),
    ) ?? [],
    sort.field,
    sort.desc,
  )
  const actions = (m: Mix): Actions => ({
    item: [
      {
        label: m.source === 'other' ? 'Open link' : `Open on ${SOURCES[m.source]}`,
        Icon: ExternalLink,
        href: m.url,
      },
      { label: 'Edit mix…', Icon: Pencil, onSelect: () => setDialog({ mix: m }) },
      {
        label: m.favourite ? 'Remove from favourites' : 'Add to favourites',
        Icon: Star,
        onSelect: () => favourite.mutate(m),
      },
      ...(m.tracks?.length
        ? [{ label: 'Tracklist…', Icon: ListMusic, onSelect: () => setTracklist(m) }]
        : []),
      { label: 'Copy link', Icon: Link2, onSelect: () => void copyLink(m.url) },
    ],
    delete: [{ label: 'Delete…', Icon: Trash2, onSelect: () => remove.mutate(m) }],
  })
  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Mixes</span>}
        switcher={switcher}
        {...collectionTools({
          label: 'Mixes',
          filter,
          onChange: setFilter,
          fields: MIX_FILTERS,
          add: (
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Add mix"
              title="Add mix"
              onClick={() => setDialog({})}
            >
              <Plus aria-hidden="true" />
            </Button>
          ),
        })}
        grid={
          <GridFieldsButton
            store={mixDisplay}
            fields={MIX_FIELDS}
            label="Grid options"
            what="mix"
            sizeLabel="Cover size"
          />
        }
        sort={
          <SortButton
            fields={MIX_SORTS}
            field={sort.field}
            desc={sort.desc}
            onChange={(field, desc) => sortStore.set({ field, desc })}
            what="mixes"
          />
        }
      />
      {mixes.isPending ? (
        <Notice title="Loading…" />
      ) : mixes.isError ? (
        <Notice title="Couldn’t load mixes">{mixes.error.message}</Notice>
      ) : mixes.data.length === 0 ? (
        <Notice title="No mixes yet">
          Add DJ mixes and radio shows you like, with their tracklists, or save them from the Feed.
        </Notice>
      ) : shown.length === 0 ? (
        <Notice title="Nothing matches" />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <CoverGrid
            items={shown}
            fields={MIX_FIELDS}
            store={mixDisplay}
            label="Mixes"
            href={(m) => m.url}
            external
            actions={actions}
            picture={(m, _size, className) => <RemoteCover url={m.image_url} className={className} />}
          />
        </div>
      )}
      {dialog && <MixDialog open onOpenChange={(o) => !o && setDialog(null)} mix={dialog.mix} />}
      <TracklistDialog mix={tracklist} onClose={() => setTracklist(null)} />
    </>
  )
}

function TracklistDialog({ mix, onClose }: { mix: Mix | null; onClose: () => void }) {
  return (
    <Dialog open={!!mix} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <div>
          <DialogTitle>Tracklist</DialogTitle>
          <DialogDescription className="mt-1">
            {[mix?.title, mix?.artist].filter(Boolean).join(' · ')}
          </DialogDescription>
        </div>
        <ol className="flex flex-col gap-1 text-[13px]">
          {mix?.tracks?.map((t, i) => (
            <li key={i} className="flex gap-2">
              <span className="w-14 shrink-0 font-mono text-muted-foreground">
                {formatTime(t.at_seconds)}
              </span>
              <span>{[t.artist, t.title].filter(Boolean).join(' – ')}</span>
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  )
}
