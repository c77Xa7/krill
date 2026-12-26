import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

const api = () => getClient()

export type SoundCloudSettings = Schemas['SoundCloudSettings']
export type Follow = Schemas['FollowOut']
export type FeedItem = Schemas['FeedItem']
export type FeedInfo = Schemas['FeedInfo']
export interface FeedFilters {
  q?: string
  /** The filter rules (the track query's), as JSON. */
  filter?: string
  sort?: 'date' | 'title' | 'account' | 'duration'
  desc?: boolean
}

export const getSoundCloudSettings = () => call(api().GET('/api/soundcloud/settings'))
/** Checked with SoundCloud, then stored; the secret never comes back. */
export const setSoundCloudCredentials = (client_id: string, client_secret: string) =>
  call(api().PUT('/api/soundcloud/credentials', { body: { client_id, client_secret } }))
export const testSoundCloudCredentials = () => call(api().POST('/api/soundcloud/credentials/test'))
export const deleteSoundCloudCredentials = () => call(api().DELETE('/api/soundcloud/credentials'))

export const listFollows = () => call(api().GET('/api/soundcloud/follows'))
/** A username or a soundcloud.com profile address; the server finds the account. */
export const addFollow = (account: string) =>
  call(api().POST('/api/soundcloud/follows', { body: { account } }))
export const deleteFollow = (id: number) =>
  call(api().DELETE('/api/soundcloud/follows/{follow_id}', { params: { path: { follow_id: id } } }))

export const feedInfo = () => call(api().GET('/api/soundcloud/feed/info'))
export const listFeed = (filters: FeedFilters, offset = 0) =>
  call(api().GET('/api/soundcloud/feed', { params: { query: { ...filters, offset, limit: 60 } } }))
/** Read the followed accounts' uploads again, as a job. */
export const refreshFeed = () => call(api().POST('/api/soundcloud/feed/refresh'))
/** Save an upload as a mix; saving it again returns the mix already saved. */
export const saveFeedItem = (id: number) =>
  call(api().POST('/api/soundcloud/feed/{item_id}/save', { params: { path: { item_id: id } } }))
