import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

export type Album = Schemas['AlbumOut']
export type AlbumDetail = Schemas['AlbumDetail']
export type Artist = Schemas['ArtistOut']
export type ArtistDetail = Schemas['ArtistDetail']
export type Track = Schemas['TrackOut']
export type FolderListing = Schemas['FolderListing']
export type MountListing = Schemas['MountListing']
export type Root = Schemas['RootOut']
export type LibrarySettings = Schemas['LibrarySettings']
export type Job = Schemas['JobOut']
export type ScanRun = Schemas['ScanRunOut']

const api = () => getClient()

// Browse
export const getAlbum = (id: number) =>
  call(api().GET('/api/albums/{album_id}', { params: { path: { album_id: id } } }))
export const getArtist = (id: number) =>
  call(api().GET('/api/artists/{artist_id}', { params: { path: { artist_id: id } } }))
export const getArtistAbout = (id: number) =>
  call(api().GET('/api/artists/{artist_id}/about', { params: { path: { artist_id: id } } }))
export type AlbumQuery = Partial<Schemas['AlbumQuery']>
export type AlbumSortField = Schemas['AlbumQuery']['sort']
export type ArtistQuery = Partial<Schemas['ArtistQuery']>
export type ArtistSortField = Schemas['ArtistQuery']['sort']
export const queryAlbums = (q: AlbumQuery, cursor?: string, signal?: AbortSignal) =>
  call(
    api().POST('/api/albums/query', {
      signal,
      body: {
        filter: q.filter ?? null,
        sort: q.sort ?? 'album_artist',
        desc: q.desc ?? false,
        cursor: cursor ?? null,
        limit: q.limit ?? 60,
      },
    }),
  )
export const queryArtists = (q: ArtistQuery, cursor?: string, signal?: AbortSignal) =>
  call(
    api().POST('/api/artists/query', {
      signal,
      body: {
        filter: q.filter ?? null,
        sort: q.sort ?? 'name',
        desc: q.desc ?? false,
        album_artists_only: q.album_artists_only ?? false,
        cursor: cursor ?? null,
        limit: 100,
      },
    }),
  )
export const getLoudness = () => call(api().GET('/api/library/loudness'))
export const getAlbumTags = (id: number) =>
  call(api().GET('/api/albums/{album_id}/tags', { params: { path: { album_id: id } } }))
export const browseFolder = (folderId?: string) =>
  call(api().GET('/api/folders', { params: { query: { folder_id: folderId } } }))

/** What has a cover: `playlist` only when the user gave it a picture of its own. */
export type ArtKind = 'album' | 'track' | 'playlist'
/** Cover art as a Blob (art needs the bearer token, so plain <img src> cannot load it). */
export async function fetchArt(
  kind: ArtKind,
  id: number,
  size: 96 | 256 | 512,
  signal?: AbortSignal,
): Promise<Blob> {
  // Ask the server each time (a short "not changed" when it is not): browsers were once told to
  // keep covers for a day, and showed the old one after a change.
  const cache = 'no-cache'
  const res =
    kind === 'playlist'
      ? await api().GET('/api/playlists/{playlist_id}/picture', {
          params: { path: { playlist_id: id } },
          parseAs: 'blob',
          signal,
          cache,
        })
      : kind === 'album'
        ? await api().GET('/api/art/albums/{album_id}', {
            params: { path: { album_id: id }, query: { size } },
            parseAs: 'blob',
            signal,
            cache,
          })
        : await api().GET('/api/art/tracks/{track_id}', {
            params: { path: { track_id: id }, query: { size } },
            parseAs: 'blob',
            signal,
            cache,
          })
  if (!res.response.ok || !(res.data instanceof Blob)) throw new ApiError('No art', res.response.status)
  return res.data
}

// Library management
export const listMountFolders = (folderId?: string) =>
  call(api().GET('/api/library/mount-folders', { params: { query: { folder_id: folderId } } }))
export const listRoots = () => call(api().GET('/api/library/roots'))
export const addRoot = (folderId: string, name?: string) =>
  call(api().POST('/api/library/roots', { body: { folder_id: folderId, name: name || null } }))
export const renameRoot = (id: number, name: string) =>
  call(api().PATCH('/api/library/roots/{root_id}', { params: { path: { root_id: id } }, body: { name } }))
export async function removeRoot(id: number) {
  const res = await api().DELETE('/api/library/roots/{root_id}', { params: { path: { root_id: id } } })
  if (!res.response.ok) throw new ApiError(`Request failed (${res.response.status}).`, res.response.status)
}
export const getSettings = () => call(api().GET('/api/library/settings'))
/** Saves only the settings given, so a page loaded a while ago never puts back old ones. */
export const putSettings = (change: Partial<LibrarySettings>) =>
  // The generated type calls every setting with a default required; the server does not.
  call(api().PUT('/api/library/settings', { body: change as Schemas['LibrarySettingsChange'] }))
export const getTrash = () => call(api().GET('/api/library/trash'))
export const emptyTrash = () => call(api().POST('/api/library/trash/empty'))
export const startScan = (full: boolean) => call(api().POST('/api/library/scan', { body: { full } }))
export const getJob = (id: number) =>
  call(api().GET('/api/jobs/{job_id}', { params: { path: { job_id: id } } }))
export const cancelJob = (id: number) =>
  call(api().POST('/api/jobs/{job_id}/cancel', { params: { path: { job_id: id } } }))
export const listScanRuns = () =>
  call(api().GET('/api/library/scan-runs', { params: { query: { limit: 10 } } }))
export const listScanErrors = (runId: number, cursor?: string) =>
  call(
    api().GET('/api/library/scan-runs/{run_id}/errors', {
      params: { path: { run_id: runId }, query: { cursor, limit: 100 } },
    }),
  )

// Tags, history and undo (M2)
export type TrackDetail = Schemas['TrackDetail']
export type Personal = Schemas['PersonalOut']
export type ChangeSet = Schemas['ChangeSetOut']
export type StorageModes = Schemas['StorageModes']
export type StorageMode = StorageModes['rating']
export type PersonalField = keyof StorageModes
export type TagChanges = Record<string, string[] | null>

export const getTrack = (id: number) =>
  call(api().GET('/api/tracks/{track_id}', { params: { path: { track_id: id } } }))
export const editTags = (id: number, changes: TagChanges) =>
  call(api().POST('/api/tracks/{track_id}/tags', { params: { path: { track_id: id } }, body: { changes } }))
export const suggestValues = (field: string, prefix: string) =>
  call(api().GET('/api/tags/suggest', { params: { query: { field, prefix, limit: 10 } } }))
export const trackHistory = (id: number) =>
  call(api().GET('/api/tracks/{track_id}/history', { params: { path: { track_id: id } } }))
export const listHistory = (cursor?: string) =>
  call(api().GET('/api/history', { params: { query: { cursor, limit: 50 } } }))
export const undoChange = (id: number) =>
  call(api().POST('/api/change-sets/{change_set_id}/undo', { params: { path: { change_set_id: id } } }))
export const undoJob = (id: number) =>
  call(api().POST('/api/jobs/{job_id}/undo', { params: { path: { job_id: id } } }))
export const setPersonal = (id: number, body: { rating?: number | null; loved?: boolean }) =>
  call(api().PUT('/api/tracks/{track_id}/personal', { params: { path: { track_id: id } }, body }))
export const setAlbumRating = (id: number, rating: number | null) =>
  call(api().PUT('/api/albums/{album_id}/rating', { params: { path: { album_id: id } }, body: { rating } }))
export const getStorageModes = () => call(api().GET('/api/personal/settings'))
export const putStorageModes = (body: StorageModes) => call(api().PUT('/api/personal/settings', { body }))
export const migratePersonal = (body: Schemas['MigrateRequest']) =>
  call(api().POST('/api/personal/migrate', { body }))

export const cleanupFolders = (dryRun: boolean) =>
  call(api().POST('/api/folders/cleanup', { body: { dry_run: dryRun } }))

/** Poll a job until it finishes. Resolves with the finished job; rejects with its error.
 * `onPoll` sees the job each time, for its progress. */
export async function waitForJob(id: number, intervalMs = 400, onPoll?: (job: Job) => void): Promise<Job> {
  for (;;) {
    const job = await getJob(id)
    onPoll?.(job)
    if (job.status === 'done') return job
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new ApiError(job.error ?? `The job was ${job.status}.`, 409)
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

// Track queries, quick search and saved filters (M3)
export type TrackRow = Schemas['TrackRow']
// Fields with server defaults are optional here (openapi-typescript marks them required).
export type TrackQuery = Partial<Schemas['TrackQuery-Input']>
const fullQuery = (q: TrackQuery): Schemas['TrackQuery-Input'] => ({
  filter: q.filter ?? null,
  q: q.q ?? null,
  sort: q.sort ?? [],
  include_missing: q.include_missing ?? false,
})
export type FilterGroup = Schemas['Group-Input']
export type FilterRule = Schemas['Rule']
export type SortKey = Schemas['SortKey']
export type SearchResults = Schemas['SearchResults']

export const queryTracks = (
  query: TrackQuery,
  page: { cursor?: string; offset?: number; limit: number; with_total: boolean },
  /** Patterns of virtual tags to answer with. */
  virtual: string[] = [],
) =>
  call(
    api().POST('/api/tracks/query', {
      body: { ...fullQuery(query), offset: 0, ...page, cursor: page.cursor ?? null, virtual },
    }),
  )
export type ColumnValues = Schemas['ColumnValues']
/** A column's distinct values over a query, with counts (the table's column filter). */
export const columnValues = (query: TrackQuery, field: string, search: string) =>
  call(
    api().POST('/api/tracks/values', {
      body: { query: fullQuery(query), field, search: search || null, limit: 500 },
    }),
  )
export const quickSearch = (q: string) =>
  call(api().GET('/api/search', { params: { query: { q, limit: 6 } } }))
