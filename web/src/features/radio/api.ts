import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

export type Station = Schemas['StationOut']
export type StationIn = Schemas['StationIn']
export type BrowserStation = Schemas['BrowserStation']
export type Mix = Schemas['MixOut']
export type MixIn = Schemas['MixIn']
export type MixLookup = Schemas['MixLookup']
export type Term = Schemas['TermOut']
export type TermKind = Term['kind']

const api = () => getClient()
const sid = (id: number) => ({ params: { path: { station_id: id } } })
const mid = (id: number) => ({ params: { path: { mix_id: id } } })

export const listStations = () => call(api().GET('/api/radio/stations'))
export const addStation = (body: StationIn) => call(api().POST('/api/radio/stations', { body }))
export const updateStation = (id: number, body: StationIn) =>
  call(api().PUT('/api/radio/stations/{station_id}', { ...sid(id), body }))
export const deleteStation = (id: number) => call(api().DELETE('/api/radio/stations/{station_id}', sid(id)))
export const playStation = (id: number) => call(api().POST('/api/radio/stations/{station_id}/play', sid(id)))
export const nowPlaying = (id: number) =>
  call(api().GET('/api/radio/stations/{station_id}/now-playing', sid(id)))
/** The image Krill stores for a station, as a Blob (it needs the bearer token). */
export async function fetchStationImage(id: number, signal?: AbortSignal): Promise<Blob> {
  const res = await api().GET('/api/radio/stations/{station_id}/image', {
    ...sid(id),
    parseAs: 'blob',
    signal,
  })
  if (!res.response.ok || !(res.data instanceof Blob)) throw new Error('No image')
  return res.data
}
/** An image of the station's own, shown instead of the one at its image address. */
export const setStationImage = (id: number, imageBase64: string) =>
  call(
    api().PUT('/api/radio/stations/{station_id}/image', { ...sid(id), body: { image_base64: imageBase64 } }),
  )
export const deleteStationImage = (id: number) =>
  call(api().DELETE('/api/radio/stations/{station_id}/image', sid(id)))
export const searchRadioBrowser = (q: { name?: string; tag?: string }) =>
  call(api().GET('/api/radio/search', { params: { query: q } }))

export const listMixes = () => call(api().GET('/api/mixes'))
export const addMix = (body: MixIn) => call(api().POST('/api/mixes', { body }))
export const updateMix = (id: number, body: MixIn) =>
  call(api().PUT('/api/mixes/{mix_id}', { ...mid(id), body }))
export const deleteMix = (id: number) => call(api().DELETE('/api/mixes/{mix_id}', mid(id)))
export const lookupMix = (url: string) => call(api().POST('/api/mixes/lookup', { body: { url } }))

export const listTerms = (kind: TermKind) => call(api().GET('/api/vocab', { params: { query: { kind } } }))
export const addTerm = (kind: TermKind, name: string) =>
  call(api().POST('/api/vocab', { body: { kind, name } }))
/** Without `apply`, only counts the tracks, stations and mixes the rename changes. */
export const renameTerm = (kind: TermKind, name: string, to: string, apply: boolean) =>
  call(api().POST('/api/vocab/rename', { body: { kind, name, to, apply } }))
export const rebuildGenres = (apply: boolean) =>
  call(getClient().POST('/api/vocab/genres/rebuild', { params: { query: { apply } } }))
export const deleteTerm = (id: number) =>
  call(api().DELETE('/api/vocab/{term_id}', { params: { path: { term_id: id } } }))

export type StaticImport = Schemas['StaticImportOut']
/** Upload a STATIC backup zip as the raw request body. */
export const importStatic = (file: File) =>
  call(
    api().POST('/api/radio/import/static', {
      body: '',
      bodySerializer: () => file,
      headers: { 'Content-Type': 'application/zip' },
    }),
  )
