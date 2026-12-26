import type { Schemas } from '@krill/api-client'
import { useQuery } from '@tanstack/react-query'

import { call } from '@/features/auth/api'
import { getClient, serverUrlStore } from '@/lib/connection'
import { createStoredValue } from '@/lib/store'

export type ShareSettings = Schemas['ShareSettings']
export type ShareLink = Schemas['ShareLinkOut']
export type ShareLinkCreated = Schemas['ShareLinkCreated']

const api = () => getClient()

export const getShareSettings = () => call(api().GET('/api/share/settings'))
export const putShareSettings = (body: ShareSettings) => call(api().PUT('/api/share/settings', { body }))
export const listShareLinks = () => call(api().GET('/api/share/links'))
export const createShareLink = (body: Schemas['ShareLinkIn']) =>
  call(api().POST('/api/share/links', { body }))
export const revokeShareLink = (id: number) =>
  call(api().POST('/api/share/links/{link_id}/revoke', { params: { path: { link_id: id } } }))

export const useShareSettings = () =>
  useQuery({ queryKey: ['share-settings'], queryFn: getShareSettings, staleTime: 60_000 })

/** The full address of a new link: the public address from Settings, else this server's. */
export function shareUrl(path: string, publicUrl: string): string {
  const base = publicUrl || serverUrlStore.get() || window.location.origin
  return base.replace(/\/+$/, '') + path
}

const values = new Map<string, string>()
const memory = {
  getItem: (k: string) => values.get(k) ?? null,
  setItem: (k: string, v: string) => void values.set(k, v),
  removeItem: (k: string) => void values.delete(k),
}

// Item menus are plain functions; ShareHost keeps this in step with the server setting so the
// menu item shows only while the feature is on.
export const shareOn = createStoredValue<boolean>('shareOn', false, memory)

/** Which album the share dialog is open for. */
export const shareDialog = createStoredValue<{ albumId: number; title: string } | null>(
  'shareDialog',
  null,
  memory,
)
