import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FileUp, FolderPlus, ListMusic, Plus, Sparkles } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { CoverGrid, text, type GridDisplay, type GridField } from '@/features/browse/cover-grid'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import { GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { listRoots } from '@/features/library/api'
import { plural } from '@/features/library/format'
import {
  createPlaylist,
  importM3U,
  listFolders,
  listPlaylists,
  type Folder,
  type M3UResult,
  type Playlist,
} from '@/features/playlists/api'
import { FolderArt, PlaylistArt } from '@/features/playlists/playlist-art'
import {
  SmartDialog,
  folderActions,
  playlistActions,
  playlistDialog,
} from '@/features/playlists/playlist-dialogs'
import { pill } from '@/features/radio/mix-parts'
import { MoreMenu } from '@/features/shell/item-actions'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { createStoredValue } from '@/lib/store'

type Open = 'new' | 'smart' | 'import' | null
type PlaylistSort = 'name' | 'track_count' | 'created_at' | 'updated_at'

const day = (iso: string) => new Date(iso).toLocaleDateString()
const PLAYLIST_FIELDS: GridField<Playlist>[] = [
  { id: 'name', label: 'Name', value: (p) => p.name },
  { id: 'track_count', label: 'Tracks', value: (p) => plural(p.track_count, 'track') },
  { id: 'kind', label: 'Smart', value: (p) => (p.kind === 'smart' ? 'Smart' : null) },
  { id: 'updated_at', label: 'Changed', value: (p) => day(p.updated_at) },
  { id: 'created_at', label: 'Created', value: (p) => day(p.created_at) },
]
const playlistDisplay = createStoredValue<GridDisplay>('krill.playlistGrid.v1', {
  size: 150,
  gap: 16,
  order: PLAYLIST_FIELDS.map((f) => f.id),
  fields: {
    name: text('l', true),
    track_count: text('m'),
    kind: pill('tl'),
    updated_at: { ...text('m'), place: 'off' },
    created_at: { ...text('m'), place: 'off' },
  },
})
const sortStore = createStoredValue<{ field: PlaylistSort; desc: boolean }>('krill.playlistSort', {
  field: 'name',
  desc: false,
})
const SORTS: { id: PlaylistSort; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'track_count', label: 'Tracks' },
  { id: 'updated_at', label: 'Changed' },
  { id: 'created_at', label: 'Created' },
]

/** Playlists in the chosen order; ties by name. */
export function sortPlaylists(list: Playlist[], field: PlaylistSort, desc: boolean): Playlist[] {
  const dir = desc ? -1 : 1
  const byName = (a: Playlist, b: Playlist) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  const key = (p: Playlist) =>
    field === 'track_count' ? p.track_count : Date.parse(p[field as 'created_at'])
  return [...list].sort((a, b) =>
    field === 'name' ? dir * byName(a, b) : dir * (key(a) - key(b)) || byName(a, b),
  )
}

type FolderTile = Folder & { playlists: Playlist[] }
// Folders share the playlists' grid options: their name, and how many playlists they hold.
const FOLDER_FIELDS: GridField<FolderTile>[] = [
  { id: 'name', label: 'Name', value: (f) => f.name },
  { id: 'track_count', label: 'Playlists', value: (f) => plural(f.playlists.length, 'playlist') },
]

export function PlaylistsPage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const playlists = useQuery({ queryKey: ['playlists'], queryFn: listPlaylists })
  const folders = useQuery({ queryKey: ['playlist-folders'], queryFn: listFolders })
  // The opened folder, in the address so Back leaves it.
  const inside = Number(useSearchParams()[0].get('folder')) || null
  const folder = folders.data?.find((f) => f.id === inside)
  const [open, setOpen] = useState<Open>(null)
  const close = () => setOpen(null)
  const [search, setSearch] = useState('')
  const s = search.trim().toLowerCase()
  const sort = sortStore.use()
  const shown = useMemo(
    () =>
      // With the folders, so that nothing moves once they are there.
      playlists.data && !folders.isPending
        ? sortPlaylists(
            // A search looks in every folder.
            playlists.data.filter((p) => (s ? p.name.toLowerCase().includes(s) : p.folder_id === inside)),
            sort.field,
            sort.desc,
          )
        : undefined,
    [playlists.data, folders.isPending, s, sort, inside],
  )
  const tiles: FolderTile[] =
    inside && !s
      ? []
      : (folders.data ?? [])
          .filter((f) => !s || f.name.toLowerCase().includes(s))
          .map((f) => ({ ...f, playlists: playlists.data?.filter((p) => p.folder_id === f.id) ?? [] }))
  const leave = () => navigate('/playlists')
  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">{folder?.name ?? 'Playlists'}</span>}
        add={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon-sm" aria-label="New or import" title="New or import">
                <Plus aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setOpen('new')}>
                <ListMusic aria-hidden="true" /> New playlist…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setOpen('smart')}>
                <Sparkles aria-hidden="true" /> New smart playlist…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => playlistDialog.set({ kind: 'folder-name', folder: null })}>
                <FolderPlus aria-hidden="true" /> New folder…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setOpen('import')}>
                <FileUp aria-hidden="true" /> Import M3U…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
        search={{ value: search, onChange: setSearch, label: 'Search playlists' }}
        grid={
          <GridFieldsButton
            store={playlistDisplay}
            fields={PLAYLIST_FIELDS}
            label="Grid options"
            what="playlist"
            sizeLabel="Tile size"
          />
        }
        sort={
          <SortButton
            fields={SORTS}
            field={sort.field}
            desc={sort.desc}
            onChange={(field, desc) => sortStore.set({ field, desc })}
            what="playlists"
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {(playlists.isPending || folders.isPending) && <Notice title="Loading…" />}
        {playlists.isError && <Notice title="Couldn’t load playlists">{playlists.error.message}</Notice>}
        {folders.isError && <Notice title="Couldn’t load folders">{folders.error.message}</Notice>}
        {folder && !s && (
          <div className="mb-5 flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Back to all playlists"
              title="Back"
              onClick={leave}
            >
              <ArrowLeft aria-hidden="true" />
            </Button>
            <h2 className="min-w-0 truncate text-lg font-bold">{folder.name}</h2>
            <MoreMenu label="More folder actions" actions={() => folderActions(qc, folder, leave)} />
          </div>
        )}
        {playlists.data?.length === 0 && !tiles.length && !folder && (
          <Notice title="No playlists yet">
            Create one here, or choose Add to playlist in the menu of a track, album, artist or label.
          </Notice>
        )}
        {s && shown?.length === 0 && !tiles.length && (
          <p className="text-muted-foreground">No playlist matches “{search}”.</p>
        )}
        {folder && !s && shown?.length === 0 && (
          <Notice title="This folder is empty">
            Choose Move to folder in a playlist’s menu, or make a new playlist here.
          </Notice>
        )}
        {tiles.length > 0 && (
          <div className={shown?.length ? 'mb-4' : undefined}>
            <CoverGrid
              items={tiles}
              fields={FOLDER_FIELDS}
              store={playlistDisplay}
              label="Folders"
              href={(f) => `/playlists?folder=${f.id}`}
              onOpen={() => setSearch('')}
              actions={(f) => folderActions(qc, f)}
              picture={(f, _size, className) => <FolderArt playlists={f.playlists} className={className} />}
            />
          </div>
        )}
        {shown && shown.length > 0 && (
          <CoverGrid
            items={shown}
            fields={PLAYLIST_FIELDS}
            store={playlistDisplay}
            label="Playlists"
            href={(p) => `/playlists/${p.id}`}
            actions={(p) => playlistActions(qc, p)}
            picture={(p, size, className) => <PlaylistArt playlist={p} size={size} className={className} />}
          />
        )}
      </div>
      <Dialog open={open === 'new'} onOpenChange={(o) => !o && close()}>
        <DialogContent>{open === 'new' && <NewForm folderId={inside} />}</DialogContent>
      </Dialog>
      <SmartDialog open={open === 'smart'} onClose={close} folderId={inside} />
      <Dialog open={open === 'import'} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-xl">{open === 'import' && <ImportForm />}</DialogContent>
      </Dialog>
    </>
  )
}

function NewForm({ folderId }: { folderId: number | null }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: () => createPlaylist(name, [], folderId),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['playlists'] })
      navigate(`/playlists/${p.id}`)
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) create.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <DialogTitle>New Playlist</DialogTitle>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={!name.trim() || create.isPending}>
          Create
        </Button>
      </div>
    </form>
  )
}

function ImportForm() {
  const qc = useQueryClient()
  const roots = useQuery({ queryKey: ['roots'], queryFn: listRoots })
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [prefix, setPrefix] = useState('')
  const [rootId, setRootId] = useState('')
  const [result, setResult] = useState<M3UResult | null>(null)
  const run = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a playlist file first.')
      const mappings = prefix.trim() && rootId ? [{ prefix: prefix.trim(), root_id: Number(rootId) }] : []
      return importM3U(name.trim() || file.name.replace(/\.m3u8?$/i, ''), await file.text(), mappings)
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['playlists'] })
      setResult(r)
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    run.mutate()
  }
  if (result)
    return (
      <div className="flex min-h-0 flex-col gap-4">
        <DialogTitle>Imported {result.playlist.name}</DialogTitle>
        <p role="status">
          {plural(result.matched, 'track')} matched
          {result.unmatched_count ? `, ${plural(result.unmatched_count, 'line')} not found` : ''}.
        </p>
        {result.unmatched.length > 0 && (
          <section
            aria-label="Not found"
            className="max-h-64 overflow-y-auto rounded-lg border-2 border-outline p-3 font-mono text-[12px]"
          >
            {result.unmatched.map((u, i) => (
              <p key={i} className="truncate" title={u}>
                {u}
              </p>
            ))}
          </section>
        )}
        <div className="flex justify-end">
          <Button asChild>
            <Link to={`/playlists/${result.playlist.id}`}>Open playlist</Link>
          </Button>
        </div>
      </div>
    )
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Import M3U</DialogTitle>
        <DialogDescription>
          Tracks are matched by path. Nothing is guessed; lines with no match are listed afterwards.
        </DialogDescription>
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Playlist file (.m3u or .m3u8)
        <input
          type="file"
          accept=".m3u,.m3u8,audio/x-mpegurl"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="text-sm"
        />
      </label>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Name
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={200}
          placeholder={file?.name.replace(/\.m3u8?$/i, '') ?? 'From the file name'}
        />
      </label>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-medium">Paths from another computer (optional)</legend>
        <div className="flex flex-wrap gap-2">
          <Input
            aria-label="Folder in the playlist"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            placeholder="D:\Music"
            className="flex-1 font-mono"
          />
          <Select
            aria-label="Is this library folder"
            value={rootId}
            onChange={(e) => setRootId(e.target.value)}
          >
            <option value="">Library folder…</option>
            {roots.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" disabled={!file || run.isPending}>
          {run.isPending ? 'Importing…' : 'Import'}
        </Button>
      </div>
    </form>
  )
}
