import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

const api = () => getClient()

export type Release = Schemas['ReleaseOut']
export type ReleasesInfo = Schemas['ReleasesInfo']
export interface ReleaseFilters {
  q?: string
  in_library?: boolean
  genre?: string
  label?: string
  kind?: 'album' | 'ep' | 'single' | 'compilation'
  source?: 'deezer' | 'apple' | 'musicbrainz'
  start?: string
  end?: string
  sort?: 'date' | 'artist' | 'title'
  desc?: boolean
}

export const releasesInfo = () => call(api().GET('/api/releases/info'))

export const listReleases = (filters: ReleaseFilters, offset = 0) =>
  call(api().GET('/api/releases', { params: { query: { ...filters, offset, limit: 60 } } }))

/** Look new releases up again, as a job. */
export const refreshReleases = () => call(api().POST('/api/releases/refresh'))

export const SOURCES = { deezer: 'Deezer', apple: 'Apple Music', musicbrainz: 'MusicBrainz' } as const
export const KINDS = { album: 'Album', ep: 'EP', single: 'Single', compilation: 'Compilation' } as const
