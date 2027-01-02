import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

const api = () => getClient()

export type PictureKind = 'artist' | 'label'
export type ImageResult = Schemas['ImageResult']

export async function fetchPicture(kind: PictureKind, name: string, signal?: AbortSignal): Promise<Blob> {
  const res = await api().GET('/api/pictures/{kind}', {
    params: { path: { kind }, query: { name } },
    parseAs: 'blob',
    signal,
  })
  if (!res.response.ok || !(res.data instanceof Blob)) throw new ApiError('No picture', res.response.status)
  return res.data
}

export const setPicture = (kind: PictureKind, name: string, imageBase64: string) =>
  call(
    api().PUT('/api/pictures/{kind}', {
      params: { path: { kind } },
      body: { name, image_base64: imageBase64 },
    }),
  )

export const deletePicture = (kind: PictureKind, name: string) =>
  call(api().DELETE('/api/pictures/{kind}', { params: { path: { kind }, query: { name } } }))

/** Find pictures as a job: for these names, or for every artist or label without one. */
export const findPictures = (kind: PictureKind, names: string[] | null) =>
  call(api().POST('/api/pictures/{kind}/find', { params: { path: { kind } }, body: { names } }))

/** Look for a cover for every album without one, as a job that ends in a plan to review. */
export const findCovers = () => call(api().POST('/api/library/find-covers'))

export const searchImages = (kind: 'album' | 'station' | PictureKind, query: string) =>
  call(api().POST('/api/pictures/search', { body: { kind, query } }))

/** An image search result's full image, fetched through the server. */
export async function fetchRemoteImage(url: string): Promise<Blob> {
  const res = await api().GET('/api/pictures/remote/image', { params: { query: { url } }, parseAs: 'blob' })
  if (!res.response.ok || !(res.data instanceof Blob))
    throw new ApiError('Couldn’t fetch that image', res.response.status)
  return res.data
}

/** What Google is asked for each kind of item. */
export function googleQuery(kind: 'album' | PictureKind, name: string, artist?: string | null): string {
  if (kind === 'album') return artist ? `${artist} - ${name}` : name
  return `${name} ${kind === 'label' ? 'record label' : 'artist'}`
}
export const googleUrl = (q: string, images = false) =>
  `https://www.google.com/search?${images ? 'tbm=isch&' : ''}q=${encodeURIComponent(q)}`

// Each site's own name for "only this kind of result".
const SITE_KIND = {
  album: { bandcamp: 'a', discogs: 'release', rym: 'l' },
  track: { bandcamp: 't', discogs: 'release', rym: 'z' },
  artist: { bandcamp: 'b', discogs: 'artist', rym: 'a' },
  label: { bandcamp: 'b', discogs: 'label', rym: 'b' },
}

/** Where an item can be looked up on the web: its Search menu. */
export function webSearches(kind: keyof typeof SITE_KIND, name: string, artist?: string | null) {
  const google = kind === 'track' ? [name, artist].filter(Boolean).join(' ') : googleQuery(kind, name, artist)
  const q = encodeURIComponent([artist, name].filter(Boolean).join(' '))
  const site = SITE_KIND[kind]
  // No /albums or the like after the words: the Spotify app searches for that instead of them.
  const spotify = kind === 'label' ? encodeURIComponent(`label:"${name}"`) : q
  return [
    { label: 'Search Google', href: googleUrl(google) },
    { label: 'Search Google Images', href: googleUrl(google, true) },
    { label: 'Search Bandcamp', href: `https://bandcamp.com/search?q=${q}&item_type=${site.bandcamp}` },
    { label: 'Search Discogs', href: `https://www.discogs.com/search/?q=${q}&type=${site.discogs}` },
    { label: 'Search RYM', href: `https://rateyourmusic.com/search?searchterm=${q}&searchtype=${site.rym}` },
    { label: 'Search Spotify', href: `https://open.spotify.com/search/${spotify}` },
  ]
}
