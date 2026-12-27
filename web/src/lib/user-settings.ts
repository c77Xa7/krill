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

/** The newest save of each key that is not done yet. */
const saves = new Map<string, { value: unknown; done: Promise<unknown> }>()
/** For each load under way, what was changed since it was asked for. */
const loads = new Set<UserSettings>()

/** Per-user UI settings on the server (ui.* keys), shared by every device of the user. A change made
 * while the answer was on its way is kept: the answer may be from before it. */
export async function getUserSettings(): Promise<UserSettings> {
  const changed: UserSettings = Object.fromEntries([...saves].map(([key, s]) => [key, s.value]))
  loads.add(changed)
  try {
    const all = { ...((await call(getClient().GET('/api/me/settings'))) as UserSettings), ...changed }
    savedSettings.set(all)
    return all
  } finally {
    loads.delete(changed)
  }
}

/** One save at a time for each key: of quick changes sent together, an older one could land last. Those
 * in between are not sent. */
export function putUserSetting(key: string, value: unknown) {
  savedSettings.set({ ...savedSettings.get(), [key]: value })
  for (const changed of loads) changed[key] = value
  const before = saves.get(key)
  const save = { value, done: Promise.resolve() as Promise<unknown> }
  const send = () =>
    call(getClient().PUT('/api/me/settings/{key}', { params: { path: { key } }, body: { value } }))
  const sent = before ? before.done.then(() => (saves.get(key) === save ? send() : undefined)) : send()
  const clear = () => {
    if (saves.get(key) === save) saves.delete(key)
  }
  save.done = sent.then(clear, clear)
  saves.set(key, save)
  return sent
}
