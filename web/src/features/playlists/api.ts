import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import { idFilters } from '@/features/downloads/filter'
import { queryAlbums, type Album, type TrackQuery } from '@/features/library/api'
import { getClient } from '@/lib/connection'

export type Playlist = Schemas['PlaylistOut']
export type Folder = Schemas['FolderOut']
export type Entry = Schemas['EntryRow']
export type M3UResult = Schemas['M3UImportResult']
export type PrefixMapping = Schemas['PrefixMapping']

const api = () => getClient()
const path = (id: number) => ({ path: { playlist_id: id } })
const fullQuery = (q: TrackQuery): Schemas['TrackQuery-Input'] => ({
  filter: q.filter ?? null,
  q: q.q ?? null,
  sort: q.sort ?? [],
  include_missing: false,
})

export const listPlaylists = () => call(api().GET('/api/playlists'))
export const getPlaylist = (id: number) =>
  call(api().GET('/api/playlists/{playlist_id}', { params: path(id) }))

export const createPlaylist = (name: string, trackIds: number[] = [], folderId: number | null = null) =>
  call(
    api().POST('/api/playlists', {
      body: { name, kind: 'manual', track_ids: trackIds, query: null, limit: null, folder_id: folderId },
    }),
  )
export const createSmartPlaylist = (
  name: string,
  query: TrackQuery,
  limit: number | null,
  folderId: number | null = null,
) =>
  call(
    api().POST('/api/playlists', {
      body: { name, kind: 'smart', query: fullQuery(query), limit, track_ids: [], folder_id: folderId },
    }),
  )
export const updatePlaylist = (
  id: number,
  body: { name?: string; query?: TrackQuery; limit?: number | null; folderId?: number | null },
) =>
  call(
    api().PATCH('/api/playlists/{playlist_id}', {
      params: path(id),
      body: {
        name: body.name ?? null,
        query: body.query ? fullQuery(body.query) : null,
        // 0 removes the limit; null leaves it as it is.
        limit: body.limit === undefined ? null : (body.limit ?? 0),
        // The same for the folder.
        folder_id: body.folderId === undefined ? null : (body.folderId ?? 0),
      },
    }),
  )
export const deletePlaylist = (id: number) =>
  call(api().DELETE('/api/playlists/{playlist_id}', { params: path(id) }))

const entryPage = (id: number, offset: number, limit: number) =>
  call(
    api().GET('/api/playlists/{playlist_id}/tracks', {
      params: { ...path(id), query: { offset, limit } },
    }),
  )

/** Every entry, a page at a time. */
export async function listEntries(id: number): Promise<Entry[]> {
  const out: Entry[] = []
  for (;;) {
    const page = await entryPage(id, out.length, 500)
    out.push(...page.items)
    if (!page.items.length || out.length >= page.total) return out
  }
}

/** The albums with these ids, in this order. */
export async function listAlbums(ids: number[]): Promise<Album[]> {
  const found: Album[] = []
  for (const filter of idFilters('album_id', ids)) {
    let cursor: string | undefined
    do {
      const page = await queryAlbums({ filter, limit: 500 }, cursor)
      found.push(...page.items)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
  }
  const at = new Map(ids.map((id, i) => [id, i]))
  return found.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0))
}

export const addTracks = (id: number, trackIds: number[], at?: number) =>
  call(
    api().POST('/api/playlists/{playlist_id}/tracks', {
      params: path(id),
      body: { track_ids: trackIds, at: at ?? null },
    }),
  )
/** Which of these tracks the playlist already holds. */
export const alreadyIn = async (id: number, trackIds: number[]) =>
  (
    await call(
      api().POST('/api/playlists/{playlist_id}/tracks/check', {
        params: path(id),
        body: { track_ids: trackIds },
      }),
    )
  ).track_ids
export const removeEntries = (id: number, entryIds: number[]) =>
  call(
    api().POST('/api/playlists/{playlist_id}/tracks/remove', {
      params: path(id),
      body: { entry_ids: entryIds },
    }),
  )
/** `to` is the index in the list without the moved entries. */
export const moveEntries = (id: number, entryIds: number[], to: number) =>
  call(
    api().POST('/api/playlists/{playlist_id}/tracks/move', {
      params: path(id),
      body: { entry_ids: entryIds, to },
    }),
  )

/** Puts the whole playlist in this order. */
export const orderEntries = (id: number, entryIds: number[]) =>
  call(
    api().POST('/api/playlists/{playlist_id}/tracks/order', {
      params: path(id),
      body: { entry_ids: entryIds },
    }),
  )

/** The entries with one album's tracks moved to just before another album's first (null: to the
 * end). An album whose tracks were spread over the playlist comes together. */
export function moveAlbum(entries: Entry[], albumId: number, before: number | null): Entry[] {
  const moving = entries.filter((e) => e.track.album_id === albumId)
  const rest = entries.filter((e) => e.track.album_id !== albumId)
  const at = before === null ? -1 : rest.findIndex((e) => e.track.album_id === before)
  const cut = at < 0 ? rest.length : at
  return [...rest.slice(0, cut), ...moving, ...rest.slice(cut)].map((e, i) => ({ ...e, position: i }))
}
/** The albums the entries' tracks are on, in the order they first come up. */
export const albumIds = (entries: Entry[]) => [...new Set(entries.flatMap((e) => e.track.album_id ?? []))]

export const setPlaylistPicture = (id: number, imageBase64: string) =>
  call(
    api().PUT('/api/playlists/{playlist_id}/picture', {
      params: path(id),
      body: { image_base64: imageBase64 },
    }),
  )
export const deletePlaylistPicture = (id: number) =>
  call(api().DELETE('/api/playlists/{playlist_id}/picture', { params: path(id) }))

export const listFolders = () => call(api().GET('/api/playlist-folders'))
export const createFolder = (name: string) => call(api().POST('/api/playlist-folders', { body: { name } }))
export const renameFolder = (id: number, name: string) =>
  call(
    api().PATCH('/api/playlist-folders/{folder_id}', { params: { path: { folder_id: id } }, body: { name } }),
  )
export const deleteFolder = (id: number) =>
  call(api().DELETE('/api/playlist-folders/{folder_id}', { params: { path: { folder_id: id } } }))

export async function exportM3U(id: number, absolutePrefix: string | null): Promise<string> {
  const res = await api().GET('/api/playlists/{playlist_id}/m3u', {
    params: {
      ...path(id),
      query: absolutePrefix === null ? {} : { paths: 'absolute', prefix: absolutePrefix || undefined },
    },
    parseAs: 'text',
  })
  if (!res.response.ok || typeof res.data !== 'string')
    throw new ApiError('Couldn’t export', res.response.status)
  return res.data
}

export const importM3U = (name: string, content: string, mappings: PrefixMapping[]) =>
  call(api().POST('/api/playlists/import-m3u', { body: { name, content, mappings } }))

/** Save text as a file through a temporary link. */
export function downloadText(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
