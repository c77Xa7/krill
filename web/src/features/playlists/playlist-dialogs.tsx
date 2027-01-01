import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowUp,
  Disc3,
  Download,
  FileText,
  Folder as FolderIcon,
  FolderInput,
  Grid3x3,
  ImagePlus,
  Images,
  ListMusic,
  Music,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { downloadActions } from '@/features/downloads/actions'
import type { FilterGroup, SortKey } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { plural } from '@/features/library/format'
import { fileToBase64 } from '@/features/plans/api'
import {
  albumIds,
  createFolder,
  createSmartPlaylist,
  deleteFolder,
  deletePlaylist,
  deletePlaylistPicture,
  exportM3U,
  listAlbums,
  listEntries,
  listFolders,
  moveAlbum,
  orderEntries,
  renameFolder,
  setPlaylistPicture,
  updatePlaylist,
  type Entry,
  type Folder,
  type Playlist,
} from '@/features/playlists/api'
import { ChartForm } from '@/features/playlists/chart-form'
import { albumList, trackList } from '@/features/playlists/share'
import { chooseImage, pasteAction, type Actions } from '@/features/shell/item-actions'
import { FilterBuilder, cleanGroup, emptyRule } from '@/features/tracks/filter-builder'
import { SortMenu } from '@/features/tracks/tracks-page'
import { copyText } from '@/lib/clipboard'
import { safeName, saveBlob } from '@/lib/save'
import { createMemoryValue } from '@/lib/store'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

type Kind = 'rename' | 'rules' | 'export' | 'folder' | 'albums' | 'chart'
type Open =
  | { kind: Kind; playlist: Playlist }
  /** Name a new folder, or rename one. */
  | { kind: 'folder-name'; folder: Folder | null }
  | null
/** The dialog a playlist's menu opened, on its page or in the grid; mounted once in the shell. */
export const playlistDialog = createMemoryValue<Open>(null)

export function PlaylistDialogs() {
  const now = playlistDialog.use()
  // What it shows stays while it fades out.
  const [d, setD] = useState(now)
  if (now && now !== d) setD(now)
  const close = () => playlistDialog.set(null)
  if (d?.kind === 'rules') return <SmartDialog open={!!now} onClose={close} playlist={d.playlist} />
  return (
    <Dialog open={!!now} onOpenChange={(o) => !o && close()}>
      <DialogContent className={d?.kind === 'chart' ? 'md:max-w-4xl' : undefined}>
        {d?.kind === 'rename' && <RenameForm playlist={d.playlist} onDone={close} />}
        {d?.kind === 'export' && <ExportForm playlist={d.playlist} onDone={close} />}
        {d?.kind === 'folder' && <FolderForm playlist={d.playlist} onDone={close} />}
        {d?.kind === 'folder-name' && <FolderNameForm folder={d.folder} onDone={close} />}
        {d?.kind === 'albums' && <MoveAlbumsForm playlist={d.playlist} onDone={close} />}
        {d?.kind === 'chart' && <ChartForm playlist={d.playlist} />}
      </DialogContent>
    </Dialog>
  )
}

export function refreshPlaylist(qc: QueryClient, id: number) {
  void qc.invalidateQueries({ queryKey: ['playlist', id] })
  void qc.invalidateQueries({ queryKey: ['playlists'] })
}

// --- a playlist's menu -------------------------------------------------------------------------

async function copyList(p: Playlist, what: 'albums' | 'tracks') {
  try {
    const entries = await listEntries(p.id)
    const albums = await listAlbums(albumIds(entries))
    if (what === 'albums') {
      if (!albums.length) return void toast.message('This playlist has no albums.')
      return await copyText(albumList(albums, p.ranked), `Copied ${plural(albums.length, 'album')}`)
    }
    if (!entries.length) return void toast.message('This playlist is empty.')
    await copyText(trackList(entries, albums, p.ranked), `Copied ${plural(entries.length, 'track')}`)
  } catch (e) {
    toast.error((e as Error).message)
  }
}

async function savePicture(qc: QueryClient, p: Playlist, image: Blob) {
  await setPlaylistPicture(p.id, await fileToBase64(image))
  void qc.invalidateQueries({ queryKey: ['art', 'playlist', p.id] })
  refreshPlaylist(qc, p.id)
  toast.success('Picture saved.')
}

export async function removePlaylist(qc: QueryClient, p: Playlist, onDeleted?: () => void) {
  if (!confirm(`Delete the playlist “${p.name}”? Its tracks stay in your library.`)) return
  try {
    await deletePlaylist(p.id)
    void qc.invalidateQueries({ queryKey: ['playlists'] })
    onDeleted?.()
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** The Download actions of a playlist: its tracks in the playlist's order. */
const playlistDownloads = (p: Playlist) =>
  downloadActions(
    p.name,
    async () => ({ track_ids: [...new Set((await listEntries(p.id)).map((e) => e.track.id))] }),
    { kind: 'playlist', id: p.id, title: p.name },
  )

/** Everything that can be done with a playlist: its page's (…) and a right-click on its cover. */
export function playlistActions(qc: QueryClient, p: Playlist, onDeleted?: () => void): Actions {
  const open = (kind: Kind) => () => playlistDialog.set({ kind, playlist: p })
  const smart = p.kind === 'smart'
  return {
    item: [
      smart
        ? { label: 'Edit rules…', Icon: Pencil, onSelect: open('rules') }
        : { label: 'Rename…', Icon: Pencil, onSelect: open('rename') },
      ...(smart ? [] : [{ label: 'Move and rank albums…', Icon: ArrowUp, onSelect: open('albums') }]),
      { label: 'Move to folder…', Icon: FolderInput, onSelect: open('folder') },
      { label: 'Export M3U…', Icon: FileText, onSelect: open('export') },
    ],
    image: [
      {
        label: p.has_picture ? 'Change picture…' : 'Upload picture…',
        Icon: ImagePlus,
        onSelect: () => chooseImage((image) => savePicture(qc, p, image)),
      },
      pasteAction(`the playlist “${p.name}”`, (client, image) => savePicture(client, p, image)),
      ...(p.has_picture
        ? [
            {
              label: 'Use album covers',
              Icon: Images,
              onSelect: () =>
                void deletePlaylistPicture(p.id)
                  .then(() => refreshPlaylist(qc, p.id))
                  .catch((e: Error) => toast.error(e.message)),
            },
          ]
        : []),
    ],
    // Not `share`, which is for links only the owner can make.
    copy: [
      { label: 'Album list', Icon: Disc3, onSelect: () => void copyList(p, 'albums') },
      { label: 'Track list', Icon: Music, onSelect: () => void copyList(p, 'tracks') },
      { label: 'Chart image…', Icon: Grid3x3, onSelect: open('chart') },
    ],
    download: playlistDownloads(p),
    delete: [{ label: 'Delete…', Icon: Trash2, onSelect: () => void removePlaylist(qc, p, onDeleted) }],
  }
}

export function folderActions(qc: QueryClient, folder: Folder, onDeleted?: () => void): Actions {
  return {
    item: [
      {
        label: 'Rename…',
        Icon: Pencil,
        onSelect: () => playlistDialog.set({ kind: 'folder-name', folder }),
      },
    ],
    delete: [
      {
        label: 'Delete folder…',
        Icon: Trash2,
        onSelect: () => {
          if (!confirm(`Delete the folder “${folder.name}”? Its playlists stay, outside any folder.`)) return
          deleteFolder(folder.id)
            .then(() => {
              void qc.invalidateQueries({ queryKey: ['playlist-folders'] })
              void qc.invalidateQueries({ queryKey: ['playlists'] })
              onDeleted?.()
            })
            .catch((e: Error) => toast.error(e.message))
        },
      },
    ],
  }
}

// --- the dialogs ---------------------------------------------------------------------------------

/** The albums of a playlist with arrows to move them (on a wide screen the mouse drags the covers
 * too), and the choice to number them (decision 243). Nothing is saved until Save. */
function MoveAlbumsForm({ playlist, onDone }: { playlist: Playlist; onDone: () => void }) {
  const qc = useQueryClient()
  const key = ['playlist', playlist.id, 'entries']
  const entries = useQuery({ queryKey: key, queryFn: () => listEntries(playlist.id) })
  const [edited, setEdited] = useState<Entry[] | null>(null)
  const [ranked, setRanked] = useState(playlist.ranked)
  const now = edited ?? entries.data ?? []
  const ids = albumIds(now)
  const first = new Map(ids.map((id) => [id, now.find((e) => e.track.album_id === id)?.track]))
  const save = useMutation({
    mutationFn: async () => {
      if (edited)
        await orderEntries(
          playlist.id,
          edited.flatMap((e) => e.entry_id ?? []),
        )
      if (ranked !== playlist.ranked) await updatePlaylist(playlist.id, { ranked })
    },
    onSuccess: () => {
      qc.setQueryData(key, now)
      refreshPlaylist(qc, playlist.id)
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const up = (i: number) => setEdited(moveAlbum(now, ids[i], ids[i - 1]))
  const down = (i: number) => setEdited(moveAlbum(now, ids[i], ids[i + 2] ?? null))
  return (
    <>
      <div>
        <DialogTitle>Move and Rank Albums</DialogTitle>
        <DialogDescription>
          The order of the albums in {playlist.name}. Each album’s tracks move with it.
        </DialogDescription>
      </div>
      {entries.isPending && <p className="text-muted-foreground">Loading…</p>}
      {entries.isError && <p className="text-destructive">{entries.error.message}</p>}
      {entries.data && !ids.length && <p className="text-muted-foreground">There are no albums to move.</p>}
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={ranked}
          onChange={(e) => setRanked(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Number the albums</span>
          <span className="block text-muted-foreground">
            A ranking: the number shows on each cover and in what you share.
          </span>
        </span>
      </label>
      <ol aria-label="Albums" className="-mx-1 flex min-h-0 flex-col gap-1 overflow-y-auto px-1">
        {ids.map((id, i) => {
          const t = first.get(id)
          return (
            <li key={id} className="flex items-center gap-3 rounded-lg bg-surface-raised px-2 py-1.5">
              {ranked && (
                <span className="w-8 shrink-0 text-right font-mono font-medium tabular-nums">{i + 1}</span>
              )}
              <Cover kind="album" id={t?.has_art ? id : null} size={96} className="w-10 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{t?.album}</span>
                <span className="block truncate text-[13px] text-muted-foreground">
                  {t?.album_artist ?? t?.artist}
                </span>
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Move ${t?.album} up`}
                disabled={i === 0}
                onClick={() => up(i)}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Move ${t?.album} down`}
                disabled={i === ids.length - 1}
                onClick={() => down(i)}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
            </li>
          )
        })}
      </ol>
      <div className="flex justify-end">
        <Button
          disabled={(!edited && ranked === playlist.ranked) || save.isPending}
          onClick={() => save.mutate()}
        >
          Save
        </Button>
      </div>
    </>
  )
}

/** Put a playlist in a folder, or in none; a new folder can be made on the way. */
function FolderForm({ playlist, onDone }: { playlist: Playlist; onDone: () => void }) {
  const qc = useQueryClient()
  const folders = useQuery({ queryKey: ['playlist-folders'], queryFn: listFolders })
  const [name, setName] = useState('')
  const move = useMutation({
    mutationFn: async (to: number | null | 'new') => {
      const folderId = to === 'new' ? (await createFolder(name)).id : to
      return updatePlaylist(playlist.id, { folderId })
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['playlist-folders'] })
      refreshPlaylist(qc, playlist.id)
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const row = (id: number | null, text: string) => {
    const here = playlist.folder_id === id
    return (
      <li key={id ?? 'none'}>
        <button
          type="button"
          disabled={here || move.isPending}
          onClick={() => move.mutate(id)}
          className={cn(
            'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent max-lg:min-h-12',
            here && 'bg-accent',
          )}
        >
          {id === null ? (
            <ListMusic className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <FolderIcon className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="flex-1 truncate font-medium">{text}</span>
          {here && <span className="text-[13px] text-muted-foreground">Here now</span>}
        </button>
      </li>
    )
  }
  return (
    <>
      <div>
        <DialogTitle>Move to Folder</DialogTitle>
        <DialogDescription>Choose a folder for {playlist.name}.</DialogDescription>
      </div>
      {folders.isError && <p className="text-destructive">{folders.error.message}</p>}
      <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" aria-label="Folders">
        {row(null, 'No folder')}
        {folders.data?.map((f) => row(f.id, f.name))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) move.mutate('new')
        }}
        className="flex items-end gap-2"
      >
        <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">
          New folder
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Name" />
        </label>
        <Button type="submit" disabled={!name.trim() || move.isPending}>
          <Plus aria-hidden="true" /> Create
        </Button>
      </form>
    </>
  )
}

function FolderNameForm({ folder, onDone }: { folder: Folder | null; onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState(folder?.name ?? '')
  const save = useMutation({
    mutationFn: () => (folder ? renameFolder(folder.id, name) : createFolder(name)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['playlist-folders'] })
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) save.mutate()
      }}
      className="flex flex-col gap-4"
    >
      <DialogTitle>{folder ? 'Rename Folder' : 'New Folder'}</DialogTitle>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={!name.trim() || save.isPending}>
          {folder ? 'Save' : 'Create'}
        </Button>
      </div>
    </form>
  )
}

function RenameForm({ playlist, onDone }: { playlist: Playlist; onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState(playlist.name)
  const save = useMutation({
    mutationFn: () => updatePlaylist(playlist.id, { name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['playlist', playlist.id] })
      void qc.invalidateQueries({ queryKey: ['playlists'] })
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) save.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <DialogTitle>Rename Playlist</DialogTitle>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={!name.trim() || save.isPending}>
          Save
        </Button>
      </div>
    </form>
  )
}

function ExportForm({ playlist, onDone }: { playlist: Playlist; onDone: () => void }) {
  const [mode, setMode] = useState<'relative' | 'absolute'>('relative')
  const [prefix, setPrefix] = useState('')
  const run = useMutation({
    mutationFn: async () => {
      const text = await exportM3U(playlist.id, mode === 'absolute' ? prefix.trim() : null)
      const file = new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' })
      await saveBlob(file, `${safeName(playlist.name, 'playlist')}.m3u8`)
    },
    onSuccess: onDone,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    run.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Export M3U</DialogTitle>
        <DialogDescription>A UTF-8 .m3u8 file with track titles and lengths.</DialogDescription>
      </div>
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 text-[13px] font-medium">Paths</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="paths"
            checked={mode === 'relative'}
            onChange={() => setMode('relative')}
            className="size-4 accent-[var(--krill-accent)]"
          />
          Relative to the music folder (save the file there)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name="paths"
            checked={mode === 'absolute'}
            onChange={() => setMode('absolute')}
            className="size-4 accent-[var(--krill-accent)]"
          />
          Full paths
        </label>
        {mode === 'absolute' && (
          <label className="flex flex-col gap-1 pl-6 text-[13px] font-medium">
            Music folder as the other player sees it
            <Input
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="D:\Music (leave empty for the server’s path)"
              className="font-mono"
            />
          </label>
        )}
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" disabled={run.isPending}>
          <Download aria-hidden="true" /> Download
        </Button>
      </div>
    </form>
  )
}

/** Create a smart playlist, or edit one's name, rules, order and limit. */
export function SmartDialog({
  open,
  onClose,
  playlist,
  folderId = null,
}: {
  open: boolean
  onClose: () => void
  playlist?: Playlist
  /** Where a new one goes. */
  folderId?: number | null
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        {open && <SmartForm playlist={playlist} folderId={folderId} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function SmartForm({
  playlist,
  folderId,
  onDone,
}: {
  playlist?: Playlist
  folderId: number | null
  onDone: () => void
}) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [name, setName] = useState(playlist?.name ?? '')
  const [group, setGroup] = useState<FilterGroup>(
    (playlist?.query?.filter as FilterGroup | null | undefined) ?? { op: 'and', rules: [emptyRule()] },
  )
  const [sort, setSort] = useState<SortKey[]>(playlist?.query?.sort ?? [])
  const [limit, setLimit] = useState(playlist?.limit ? String(playlist.limit) : '')
  const save = useMutation({
    mutationFn: () => {
      const query = { filter: cleanGroup(group), sort }
      const n = limit ? Number(limit) : null
      return playlist
        ? updatePlaylist(playlist.id, { name, query, limit: n })
        : createSmartPlaylist(name, query, n, folderId)
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['playlists'] })
      void qc.invalidateQueries({ queryKey: ['playlist', p.id] })
      onDone()
      if (!playlist) navigate(`/playlists/${p.id}`)
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) save.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-col gap-4">
      <div>
        <DialogTitle>{playlist ? 'Edit Smart Playlist' : 'New Smart Playlist'}</DialogTitle>
        <DialogDescription>
          Tracks that match these rules, updated as your library and play history change.
        </DialogDescription>
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
      </label>
      <div className="min-h-0 overflow-y-auto">
        <FilterBuilder group={group} onChange={setGroup} />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <SortMenu random sort={sort} onChange={setSort} />
        <label className="flex items-center gap-2 text-[13px] font-medium">
          Limit to
          <Input
            type="number"
            min={1}
            max={10000}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            className="w-24"
            placeholder="No limit"
          />
          tracks
        </label>
        <Button type="submit" className="ml-auto" disabled={!name.trim() || save.isPending}>
          {playlist ? 'Save' : 'Create'}
        </Button>
      </div>
    </form>
  )
}
