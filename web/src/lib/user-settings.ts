import { call } from '@/features/auth/api'
import { getClient, tokenStore } from '@/lib/connection'
import { createStoredValue } from '@/lib/store'

type UserSettings = Record<string, unknown>

/** The settings as this device last knew them, so the app opens with the user's own tabs and
 * layout before (or without) an answer from the server. Forgotten on sign-out. */
export const savedSettings = createStoredValue<UserSettings | null>('krill.userSettings', null)
tokenStore.subscribe(() => {
  if (!tokenStore.get()) savedSettings.set(null)
})

/** Per-user UI settings on the server (ui.* keys), shared by every device of the user. */
export async function getUserSettings(): Promise<UserSettings> {
  const all = (await call(getClient().GET('/api/me/settings'))) as UserSettings
  savedSettings.set(all)
  return all
}

export function putUserSetting(key: string, value: unknown) {
  savedSettings.set({ ...savedSettings.get(), [key]: value })
  return call(getClient().PUT('/api/me/settings/{key}', { params: { path: { key } }, body: { value } }))
}
