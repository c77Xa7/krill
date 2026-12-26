import { devicePrefs } from '@/features/transcode/api'

import { accessKeyStore, getClient, serverUrlStore, tokenStore } from './connection'
import {
  KrillPlayer,
  nativeNetwork,
  type KrillPlayerPlugin,
  type NativeNetwork,
  type NativeSession,
} from './platform'
import { profileStore } from './profile'
import { startTv } from './tv'

/** Where an app shell keeps the device token outside the web view (Android, Windows). */
export interface SessionStore {
  getSession(): Promise<
    Pick<NativeSession, 'serverUrl' | 'token'> & Partial<Pick<NativeSession, 'access'>> & { tv?: boolean }
  >
  setSession(session: NativeSession): Promise<void>
}

/** Load the saved token before the app renders, then send every sign-in, sign-out, server and
 * transcode change back to the store. */
export async function syncSession(store: SessionStore): Promise<void> {
  const saved = await store.getSession()
  if (saved.tv) startTv()
  if (saved.serverUrl && !serverUrlStore.get()) serverUrlStore.set(saved.serverUrl)
  const sameServer = saved.serverUrl === serverUrlStore.get()
  tokenStore.set(sameServer ? (saved.token ?? null) : null)
  accessKeyStore.set(sameServer ? (saved.access ?? null) : null)
  // Whose token it is; unknown from a sign-out until the server has said who is in now, so that
  // nothing kept for one profile is sent as another.
  let profile = tokenStore.get() ? (profileStore.get()?.id ?? null) : null
  const push = () =>
    void store
      .setSession({
        serverUrl: serverUrlStore.get(),
        token: tokenStore.get(),
        access: accessKeyStore.get(),
        prefs: devicePrefs.get(),
        profile,
      })
      .catch(() => undefined)
  serverUrlStore.subscribe(push)
  tokenStore.subscribe(() => {
    if (!tokenStore.get()) profile = null
    push()
  })
  profileStore.subscribe(() => {
    profile = profileStore.get()?.id ?? null
    push()
  })
  accessKeyStore.subscribe(push)
  devicePrefs.subscribe(push)
  push()
}

/**
 * Android (T10.1): the device token lives in the plugin's encrypted storage, so the native player
 * and Android Auto can reach the server when the web view is gone.
 */
export async function startNativeSession(plugin: KrillPlayerPlugin = KrillPlayer): Promise<void> {
  await syncSession(plugin)
  void watchNetwork(plugin).catch(() => undefined)
}

const RETRY_MS = 10_000

/** Online and mobile-data state for the transcode policy and the offline banner (T11.1, T11.3).
 * Android can say "no network" when the server still answers (a VPN, a network it had blocked in
 * the background), so Krill only counts as offline once the server does not answer either, and
 * looks again until it does. */
async function watchNetwork(plugin: KrillPlayerPlugin) {
  let turn = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const apply = async (n: NativeNetwork) => {
    const mine = ++turn
    clearTimeout(retry)
    const online = n.online || (await serverAnswers())
    if (mine !== turn) return // a newer report came in while the server was asked
    nativeNetwork.set({ ...n, online })
    if (!online) retry = setTimeout(() => void refresh(), RETRY_MS)
  }
  const refresh = async () => apply(await plugin.getNetwork())
  await plugin.addListener('network', (n) => void apply(n))
  await refresh()
}

async function serverAnswers(): Promise<boolean> {
  try {
    return (await getClient().GET('/api/health', { signal: AbortSignal.timeout(4000) })).response.ok
  } catch {
    return false
  }
}
