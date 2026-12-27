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

/** The newest save of each key that is not done yet. */
const saves = new Map<string, { done: Promise<unknown> }>()

/** One save at a time for each key: of quick changes sent together, an older one could land last. Those
 * in between are not sent. */
export function putUserSetting(key: string, value: unknown) {
  savedSettings.set({ ...savedSettings.get(), [key]: value })
  const before = saves.get(key)
  const save = { done: Promise.resolve() as Promise<unknown> }
  const send = () =>
    call(getClient().PUT('/api/me/settings/{key}', { params: { path: { key } }, body: { value } }))
  const sent = before ? before.done.then(() => (saves.get(key) === save ? send() : undefined)) : send()
  save.done = sent
    .catch(() => undefined)
    .then(() => {
      if (saves.get(key) === save) saves.delete(key)
    })
  saves.set(key, save)
  return sent
}
