import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { rowsOf } from '@/features/downloads/actions'
import { plural } from '@/features/library/format'
import type { Target } from '@/features/plans/api'
import { addTracks, alreadyIn, createPlaylist, listPlaylists, type Playlist } from '@/features/playlists/api'
import { PlaylistArt } from '@/features/playlists/playlist-art'

// What the "Add to playlist" dialog adds, and what it is called there. Any page can open it.
type Adding = { target: Target; label: string }
let current: Adding | null = null
const listeners = new Set<() => void>()

export const addToPlaylist = {
  set(next: Adding | null) {
    current = next
    listeners.forEach((l) => l())
  },
  open: (target: Target, label: string) => addToPlaylist.set({ target, label }),
  close: () => addToPlaylist.set(null),
  use: () =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      () => current,
      () => null,
    ),
}

/** Host for the dialog; mounted once in the app shell. */
export function AddToPlaylistDialog() {
  const adding = addToPlaylist.use()
  return (
    <Dialog open={!!adding} onOpenChange={(o) => !o && addToPlaylist.close()}>
      <DialogContent>{adding && <AddForm {...adding} />}</DialogContent>
    </Dialog>
  )
}

/** The tracks to add: albums, artists and labels are looked up when a playlist is picked. */
async function trackIds(target: Target) {
  const ids = 'track_ids' in target ? target.track_ids : (await rowsOf(target)).map((r) => r.id)
  if (!ids.length) throw new Error('There are no tracks to add.')
  return ids
}

function AddForm({ target, label }: Adding) {
  const qc = useQueryClient()
  const playlists = useQuery({ queryKey: ['playlists'], queryFn: listPlaylists })
  const [name, setName] = useState('')
  const [search, setSearch] = useState('')
  /** Picked, but it already holds some of the tracks: ask first. */
  const [again, setAgain] = useState<{ p: Playlist; ids: number[]; held: Set<number> } | null>(null)
  const done = ({ p, ids }: { p: { id: number; name: string }; ids: number[] }) => {
    void qc.invalidateQueries({ queryKey: ['playlists'] })
    void qc.invalidateQueries({ queryKey: ['playlist', p.id] })
    toast.success(`Added ${plural(ids.length, 'track')} to ${p.name}`)
    addToPlaylist.close()
  }
  const add = useMutation({
    mutationFn: async ({ p, ids }: { p: Playlist; ids?: number[] }) => {
      if (ids) return { p: await addTracks(p.id, ids), ids }
      const all = await trackIds(target)
      const held = new Set(await alreadyIn(p.id, all))
      if (!held.size) return { p: await addTracks(p.id, all), ids: all }
      setAgain({ p, ids: all, held })
      return null
    },
    onSuccess: (added) => added && done(added),
    onError: (e) => toast.error(e.message),
  })
  const create = useMutation({
    mutationFn: async () => {
      const ids = await trackIds(target)
      return { p: await createPlaylist(name, ids), ids }
    },
    onSuccess: done,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) create.mutate()
  }
  const manual = playlists.data?.filter((p) => p.kind === 'manual') ?? []
  const s = search.trim().toLowerCase()
  // The one edited last first: it is most often the one being filled.
  const shown = manual
    .filter((p) => p.name.toLowerCase().includes(s))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  if (again) {
    const { p, ids, held } = again
    const fresh = ids.filter((id) => !held.has(id))
    const count = ids.length - fresh.length
    const what =
      ids.length === 1
        ? 'This track is'
        : fresh.length
          ? `${count.toLocaleString()} of these ${plural(ids.length, 'track')} ${count === 1 ? 'is' : 'are'}`
          : `All ${plural(ids.length, 'track')} are`
    return (
      <>
        <div>
          <DialogTitle>Already in This Playlist</DialogTitle>
          <DialogDescription>
            {what} already in {p.name}. Adding again puts {ids.length === 1 ? 'it' : 'them'} there twice.
          </DialogDescription>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={add.isPending} onClick={() => setAgain(null)}>
            Back
          </Button>
          <Button variant="outline" disabled={add.isPending} onClick={() => add.mutate({ p, ids })}>
            Add again
          </Button>
          {fresh.length > 0 && (
            <Button disabled={add.isPending} onClick={() => add.mutate({ p, ids: fresh })}>
              Add the other {fresh.length.toLocaleString()}
            </Button>
          )}
        </div>
      </>
    )
  }
  return (
    <>
      <div>
        <DialogTitle>Add to Playlist</DialogTitle>
        <DialogDescription>Add {label} to the end of a playlist.</DialogDescription>
      </div>
      {playlists.isError && <p className="text-destructive">{playlists.error.message}</p>}
      {manual.length > 0 && (
        <Input
          type="search"
          aria-label="Search playlists"
          placeholder="Search playlists"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {manual.length > 0 && !shown.length && (
        <p className="text-muted-foreground">No playlist matches “{search}”.</p>
      )}
      {shown.length > 0 && (
        <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" aria-label="Playlists">
          {shown.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={add.isPending}
                onClick={() => add.mutate({ p })}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-accent"
              >
                <PlaylistArt playlist={p} size={96} className="w-9 shrink-0" />
                <span className="flex-1 truncate font-medium">{p.name}</span>
                <span className="text-[13px] text-muted-foreground">{plural(p.track_count, 'track')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={onSubmit} className="flex items-end gap-2">
        <label className="flex flex-1 flex-col gap-1 text-[13px] font-medium">
          New playlist
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Name" />
        </label>
        <Button type="submit" disabled={!name.trim() || create.isPending}>
          <Plus aria-hidden="true" /> Create
        </Button>
      </form>
    </>
  )
}
