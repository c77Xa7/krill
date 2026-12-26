import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

export type ImportRun = Schemas['ImportOut']
export type Policy = Schemas['PlanRequest']['policy']
export type Mapping = Schemas['Mapping']

const api = () => getClient()
const path = (id: number) => ({ params: { path: { import_id: id } } })

/** Upload the XML as the raw request body (it can be hundreds of megabytes). */
export const uploadMusicBee = (file: File) =>
  call(
    api().POST('/api/imports/musicbee', {
      body: '',
      bodySerializer: () => file,
      headers: { 'Content-Type': 'application/xml' },
    }),
  )
export const listImports = () => call(api().GET('/api/imports'))
export const getImport = (id: number) => call(api().GET('/api/imports/{import_id}', path(id)))
export const matchImport = (id: number, mappings: Mapping[]) =>
  call(api().POST('/api/imports/{import_id}/match', { ...path(id), body: { mappings } }))
export const planImport = (id: number, policy: Policy, acceptFuzzy: string[]) =>
  call(
    api().POST('/api/imports/{import_id}/plan', {
      ...path(id),
      body: { policy, accept_fuzzy: acceptFuzzy },
    }),
  )
export const finishImport = (id: number) => call(api().POST('/api/imports/{import_id}/finish', path(id)))
export const deleteImport = (id: number) => call(api().DELETE('/api/imports/{import_id}', path(id)))

export const BUSY = new Set(['uploaded', 'analysing', 'matching', 'planning', 'finishing'])
