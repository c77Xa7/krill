import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, GripVertical, Pencil, Trash2, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { toast } from '@/lib/toast'

import { PlayAll } from '@/features/player/play-all'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { AlbumGrid, type GridItemProps } from '@/features/browse/cover-grid'
import { BrowseHeader, ItemHead, Notice } from '@/features/browse/parts'
import { TrackArt } from '@/features/library/cover'
import type { Album } from '@/features/library/api'
import { formatDuration, plural } from '@/features/library/format'
import {
  albumIds,
  getPlaylist,
  listAlbums,
  listEntries,
  moveAlbum,
  moveEntries,
  orderEntries,
  removeEntries,
  type Entry,
  type Playlist,
} from '@/features/playlists/api'
import { PlaylistArt } from '@/features/playlists/playlist-art'
import {
  playlistActions,
  playlistDialog,
  refreshPlaylist,
  removePlaylist,
} from '@/features/playlists/playlist-dialogs'
import {
  ContextActions,
  MoreMenu,
  albumActions,
  trackActions,
  type Action,
  type Actions,
} from '@/features/shell/item-actions'
import { usePhoneLayout } from '@/lib/phone'
import { createStoredValue } from '@/lib/store'
import { cn } from '@/lib/utils'

/** A playlist's page: the albums its tracks are on, or the tracks themselves, in order. */
const playlistView = createStoredValue<'albums' | 'tracks'>('krill.playlistView', 'albums')

export function PlaylistPage() {
  const id = Number(useParams().playlistId)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const playlist = useQuery({
    queryKey: ['playlist', id],
    queryFn: () => getPlaylist(id),
    enabled: Number.isInteger(id),
    // From the grid it opened from: its picture is there at once, to grow into.
    placeholderData: () => qc.getQueryData<Playlist[]>(['playlists'])?.find((p) => p.id === id),
  })
  const entries = useQuery({
    queryKey: ['playlist', id, 'entries'],
    queryFn: () => listEntries(id),
    enabled: Number.isInteger(id),
  })
  const view = playlistView.use()
  const refresh = () => refreshPlaylist(qc, id)

  if (playlist.isPending) return <Notice title="Loading…" />
  if (playlist.isError) return <Notice title="Couldn’t load this playlist">{playlist.error.message}</Notice>
  const p = playlist.data
  const smart = p.kind === 'smart'
  const leave = () => navigate('/playlists')
  return (
    <>
      <BrowseHeader title={<span className="font-bold">{p.name}</span>} />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
        <div className="mb-5">
          <ItemHead
            picture={<PlaylistArt playlist={p} className="w-full" />}
            name={p.name}
            detail={`${smart ? 'Smart playlist · ' : ''}${plural(p.track_count, 'track')}${smart && p.limit ? ` (limit ${p.limit})` : ''}`}
          >
            <div role="toolbar" aria-label="Playlist" className="flex w-full flex-wrap items-center gap-2">
              <PlayAll tracks={(entries.data ?? []).map((e) => e.track)} label={`“${p.name}”`} />
              {/* Phones have these two in the menu only. */}
              <Button
                variant="outline"
                size="icon-sm"
                className="max-sm:hidden"
                aria-label={smart ? 'Edit rules' : 'Rename'}
                title={smart ? 'Edit rules' : 'Rename'}
                onClick={() => playlistDialog.set({ kind: smart ? 'rules' : 'rename', playlist: p })}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                className="max-sm:hidden"
                aria-label="Delete"
                title="Delete"
                onClick={() => void removePlaylist(qc, p, leave)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
              <MoreMenu label="More playlist actions" actions={() => playlistActions(qc, p, leave)} />
              <Segmented
                label="View"
                size="sm"
                options={[
                  { value: 'albums', label: 'Albums' },
                  { value: 'tracks', label: 'Tracks' },
                ]}
                value={view}
                onChange={(v) => playlistView.set(v)}
              />
            </div>
          </ItemHead>
        </div>
        {entries.isError && <Notice title="Couldn’t load tracks">{entries.error.message}</Notice>}
        {entries.data?.length === 0 && (
          <Notice title={smart ? 'No tracks match' : 'This playlist is empty'}>
            {smart
              ? 'Edit the rules to match more tracks.'
              : 'Right-click a track, album, artist or label (on a phone touch and hold it, then tap (…)) and choose Add to playlist.'}
          </Notice>
        )}
        {entries.data &&
          entries.data.length > 0 &&
          (view === 'albums' ? (
            <Albums playlist={p} entries={entries.data} onChanged={refresh} />
          ) : smart ? (
            <ol aria-label={`${p.name} tracks`} className="flex flex-col">
              {entries.data.map((e) => (
                <li key={e.position}>
                  <Row entry={e} go={navigate} />
                </li>
              ))}
            </ol>
          ) : (
            <SortableEntries playlist={p} entries={entries.data} onChanged={refresh} />
          ))}
      </div>
    </>
  )
}

/** The albums the playlist's tracks are on, in the order they first come up. With a mouse a cover
 * is dragged to its place; Move and rank albums… in the menu does the same with arrows. */
function Albums({
  playlist,
  entries,
  onChanged,
}: {
  playlist: Playlist
  entries: Entry[]
  onChanged: () => void
}) {
  const qc = useQueryClient()
  const phone = usePhoneLayout()
  const manual = playlist.kind === 'manual'
  const ids = albumIds(entries)
  const found = useQuery({
    // In any order: moving an album asks for nothing new.
    queryKey: ['playlist', playlist.id, 'albums', [...ids].sort((a, b) => a - b)],
    queryFn: () => listAlbums(ids),
    enabled: ids.length > 0,
  })
  const byId = new Map(found.data?.map((a) => [a.id, a]))
  const albums = ids.flatMap((id) => byId.get(id) ?? [])
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }))
  const move = useMutation({
    mutationFn: (next: Entry[]) =>
      orderEntries(
        playlist.id,
        next.flatMap((e) => e.entry_id ?? []),
      ),
    onMutate: (next) => qc.setQueryData(['playlist', playlist.id, 'entries'], next),
    onSettled: onChanged,
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (a: Album) =>
      removeEntries(
        playlist.id,
        entries.flatMap((e) => (e.track.album_id === a.id ? (e.entry_id ?? []) : [])),
      ),
    onSuccess: (_, a) => {
      onChanged()
      toast.success(`Removed “${a.title}” from ${playlist.name}`)
    },
    onError: (e) => toast.error(e.message),
  })
  function onDragEnd({ active, over }: DragEndEvent) {
    // The click that ends a drag must not open the album it was on.
    setTimeout(() => window.removeEventListener('click', stop, true), 50)
    if (!over || active.id === over.id) return
    const from = ids.indexOf(Number(active.id))
    const to = ids.indexOf(Number(over.id))
    const next = arrayMove(ids, from, to)
    move.mutate(moveAlbum(entries, Number(active.id), next[to + 1] ?? null))
  }
  const loose = entries.filter((e) => !e.track.album_id).length
  const grid = (
    <AlbumGrid
      albums={albums}
      rank={playlist.ranked ? (_, i) => i + 1 : undefined}
      Item={manual && !phone ? DragItem : undefined}
      actions={(a) => ({
        ...albumActions(a),
        ...(manual && {
          item: [{ label: 'Remove from playlist', Icon: X, onSelect: () => remove.mutate(a) }],
        }),
      })}
    />
  )
  return (
    <>
      {found.isError && <Notice title="Couldn’t load albums">{found.error.message}</Notice>}
      {found.isLoading && <Notice title="Loading albums…" />}
      {found.data &&
        (manual && !phone ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={() => window.addEventListener('click', stop, true)}
            onDragEnd={onDragEnd}
            onDragCancel={() => window.removeEventListener('click', stop, true)}
          >
            <SortableContext items={albums.map((a) => a.id)} strategy={rectSortingStrategy}>
              {grid}
            </SortableContext>
          </DndContext>
        ) : (
          grid
        ))}
      {loose > 0 && (
        <p className="mt-4 text-[13px] text-muted-foreground">
          {plural(loose, 'track')} without an album: see Tracks.
        </p>
      )}
    </>
  )
}
const stop = (e: Event) => e.preventDefault()

/** An album's place in the grid, dragged by its cover. */
function DragItem({ id, className, children }: GridItemProps) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <li
      ref={setNodeRef}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(className, isDragging && 'z-10 cursor-grabbing opacity-90')}
    >
      {children}
    </li>
  )
}

/** A track of the playlist, with its menu on right-click and on its (…) button. `own` is what the
 * playlist adds to a track's usual menu. */
function Row({
  entry,
  own = [],
  go,
  children,
}: {
  entry: Entry
  own?: Action[]
  go: (path: string) => void
  children?: ReactNode
}) {
  const t = entry.track
  const actions = (): Actions => ({ ...trackActions([t.id], t, go), item: own })
  return (
    <ContextActions actions={actions}>
      <div className="mb-1 flex min-h-12 items-center gap-3 rounded-lg bg-surface px-2 py-1 text-sm lg:bg-surface-raised">
        {children}
        <span className="w-8 shrink-0 text-right font-mono text-[13px] text-muted-foreground tabular-nums">
          {entry.position + 1}
        </span>
        <TrackArt track={t} className="max-lg:hidden" />
        <div className="min-w-0 flex-1">
          <Link to={`/tracks/${t.id}`} className="block truncate font-medium hover:underline">
            {t.title ?? t.file_name}
          </Link>
          <p className="truncate text-[13px] text-muted-foreground">
            {t.artist ?? 'Unknown artist'}
            {t.album ? ` · ${t.album}` : ''}
          </p>
        </div>
        <span className="w-14 shrink-0 text-right font-mono text-[13px] text-muted-foreground tabular-nums">
          {formatDuration(t.duration)}
        </span>
        <MoreMenu variant="ghost" label={`More for ${t.title ?? t.file_name}`} actions={actions} />
      </div>
    </ContextActions>
  )
}

// shortcut: renders every entry (no virtualisation); fine for thousands, virtualise if playlists
// near the 20,000 limit feel slow.
function SortableEntries({
  playlist,
  entries,
  onChanged,
}: {
  playlist: Playlist
  entries: Entry[]
  onChanged: () => void
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const key = ['playlist', playlist.id, 'entries']
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const move = useMutation({
    mutationFn: ({ entryId, to }: { entryId: number; to: number }) => moveEntries(playlist.id, [entryId], to),
    onMutate: ({ entryId, to }) => {
      const from = entries.findIndex((e) => e.entry_id === entryId)
      qc.setQueryData<Entry[]>(key, (old) =>
        old ? arrayMove(old, from, to).map((e, i) => ({ ...e, position: i })) : old,
      )
    },
    onSettled: onChanged,
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (entryId: number) => removeEntries(playlist.id, [entryId]),
    onSuccess: onChanged,
    onError: (e) => toast.error(e.message),
  })
  const ids = entries.map((e) => e.entry_id ?? -1)
  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    move.mutate({ entryId: Number(active.id), to: ids.indexOf(Number(over.id)) })
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{
        screenReaderInstructions: {
          draggable:
            'To move a track, press space or enter on its handle, use the arrow keys, then press space or enter to drop it. Escape cancels.',
        },
        announcements: {
          onDragStart: ({ active }) => `Picked up position ${ids.indexOf(Number(active.id)) + 1}.`,
          onDragOver: ({ over }) => (over ? `Over position ${ids.indexOf(Number(over.id)) + 1}.` : undefined),
          onDragEnd: ({ over }) =>
            over ? `Dropped at position ${ids.indexOf(Number(over.id)) + 1}.` : 'Dropped.',
          onDragCancel: () => 'Move cancelled.',
        },
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol aria-label={`${playlist.name} tracks`} className="flex flex-col">
          {entries.map((e, i) => {
            const entryId = e.entry_id ?? -1
            return (
              <SortableRow
                key={entryId}
                entry={e}
                go={navigate}
                own={[
                  {
                    label: 'Remove from playlist',
                    Icon: X,
                    onSelect: () => remove.mutate(entryId),
                  },
                  {
                    label: 'Move up',
                    Icon: ArrowUp,
                    disabled: i === 0,
                    onSelect: () => move.mutate({ entryId, to: i - 1 }),
                  },
                  {
                    label: 'Move down',
                    Icon: ArrowDown,
                    disabled: i === entries.length - 1,
                    onSelect: () => move.mutate({ entryId, to: i + 1 }),
                  },
                ]}
              />
            )
          })}
        </ol>
      </SortableContext>
    </DndContext>
  )
}

function SortableRow({ entry, own, go }: { entry: Entry; own: Action[]; go: (path: string) => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: entry.entry_id ?? -1 })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? 'relative z-10 bg-surface-raised shadow-hard' : undefined}
    >
      <Row entry={entry} own={own} go={go}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Move ${entry.track.title ?? entry.track.file_name}, position ${entry.position + 1}`}
          className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
        >
          <GripVertical className="size-4" aria-hidden="true" />
        </button>
      </Row>
    </li>
  )
}
