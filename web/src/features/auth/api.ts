import { plural } from '@/features/library/format'
import { copyAnswered, LOCAL_ME, tellCar } from '@/features/local/server'
import {
  accessKeyStore,
  getClient,
  isInsecure,
  LOCAL,
  normaliseServerUrl,
  serverIdStore,
  serverUrlStore,
  tokenStore,
  trialClient,
} from '@/lib/connection'
import { desktopSystem, isDesktop, isNative, KrillPlayer, type AccessKey } from '@/lib/platform'
import { leaveProfile, profileStore } from '@/lib/profile'

export class ApiError extends Error {
  readonly status: number
  readonly retryAfter?: number
  constructor(message: string, status: number, retryAfter?: number) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

const UNREACHABLE = 'Couldn’t reach the server. Check the address and that Krill is running.'

export async function call<T>(
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let res: { data?: T; error?: unknown; response: Response }
  try {
    res = await request
  } catch {
    throw new ApiError(UNREACHABLE, 0)
  }
  // A 204 (or any empty success) has no body: that is success, with `undefined` as the data.
  if (res.error !== undefined || !res.response.ok) {
    const detail = (res.error as { detail?: unknown } | undefined)?.detail
    // FastAPI validation errors are a list; show the first message without pydantic's prefix.
    const first = Array.isArray(detail) ? (detail[0] as { msg?: unknown } | undefined)?.msg : undefined
    const message =
      typeof detail === 'string'
        ? detail
        : typeof first === 'string'
          ? first.replace(/^Value error, /, '')
          : `Request failed (${res.response.status}).`
    const retry = Number(res.response.headers.get('Retry-After')) || undefined
    throw new ApiError(message, res.response.status, retry)
  }
  return res.data as T
}

/** The address is another server's, and this phone still keeps things of the one it used. */
export class OtherServerError extends Error {}

/** Removes what this app keeps of the server it used. */
async function leaveServer(leave: boolean) {
  if (isNative()) {
    const { downloads, changes } = await KrillPlayer.getKept()
    const kept = [
      downloads && plural(downloads, 'downloaded track'),
      changes && `${plural(changes, 'play or rating', 'plays and ratings')} not sent yet`,
    ].filter(Boolean)
    if (kept.length && !leave) throw new OtherServerError(kept.join(' and '))
  }
  leaveProfile() // first, while requests still go to the old server
  if (isNative()) await KrillPlayer.leaveServer()
}

/** Use the app without a server: radio, mixes and new releases, kept on this device (decision 210). */
export async function goLocal(leave = false) {
  const before = serverUrlStore.get()
  if (before && before !== LOCAL) await leaveServer(leave)
  tokenStore.set(null)
  accessKeyStore.set(null)
  serverIdStore.set(null)
  serverUrlStore.set(LOCAL)
  profileStore.set(LOCAL_ME)
  copyAnswered.set(false)
  tokenStore.set('local') // signed in, to the pages; there is nobody to send it to
  tellCar()
}

/** Check that `input` points at a Krill server, then remember it with its Cloudflare Access key.
 * Going to another server removes what the phone keeps of the old one, once `leave` allows it. */
export async function connect(input: string, key: AccessKey | null = null, leave = false) {
  const url = normaliseServerUrl(input)
  if (key && isInsecure(url)) throw new Error('A Cloudflare Access key is only sent over https://.')
  let status
  try {
    status = await call(trialClient(url, key).GET('/api/auth/status'))
  } catch (e) {
    if (e instanceof ApiError && e.status !== 0) {
      throw new ApiError('A server answered, but it doesn’t look like Krill.', e.status)
    }
    // Access answers a wrong key with its login page, which looks like no answer from here.
    if (key) throw new ApiError(`${UNREACHABLE} Check the Cloudflare Access key and its settings too.`, 0)
    throw e
  }
  const before = serverUrlStore.get()
  const id = status.server_id ?? null // none from a server older than this app
  const known = serverIdStore.get()
  // A server can have several addresses (at home, over Tailscale): only its ID tells.
  if (before && (id && known ? id !== known : before !== url)) await leaveServer(leave)
  if (before !== url) {
    // Dropped first: neither may ever be paired with the new address.
    tokenStore.set(null)
    accessKeyStore.set(null)
  }
  serverUrlStore.set(url)
  serverIdStore.set(id)
  accessKeyStore.set(key)
  return status
}

export async function authStatus() {
  const status = await call(getClient().GET('/api/auth/status'))
  // Connected before servers had an ID.
  if (!serverIdStore.get()) serverIdStore.set(status.server_id ?? null)
  return status
}

/** The name an app shell's device token gets in Settings → Apps and devices; null in a browser. */
export function deviceName(): string | null {
  return isNative() ? 'Krill for Android' : isDesktop() ? `Krill for ${desktopSystem()}` : null
}

/** Keep a new session token. The Android and Windows apps trade it for a device token, which does
 * not expire and which Android Auto can use (T10.1, T12.1), then end the session. */
export async function keepToken(token: string, name = deviceName()) {
  tokenStore.set(token)
  if (!name) return
  const device = await call(getClient().POST('/api/auth/device-tokens', { body: { name } }))
  await getClient()
    .POST('/api/auth/logout')
    .catch(() => undefined) // the session would expire on its own
  tokenStore.set(device.token)
}

/** After any sign-in: keep the token and note who this is. */
export async function enter(token: string) {
  await keepToken(token)
  await me()
}

export async function setupOwner(username: string, password: string, setupCode: string) {
  const data = await call(
    getClient().POST('/api/auth/setup', { body: { username, password, setup_code: setupCode } }),
  )
  await enter(data.token)
}

export async function login(username: string, password: string) {
  const data = await call(getClient().POST('/api/auth/login', { body: { username, password } }))
  await enter(data.token)
}

/** In as a profile that needs no sign-in. */
export async function openProfile(id: number) {
  const data = await call(getClient().POST('/api/auth/open', { body: { profile_id: id } }))
  await enter(data.token)
}

export async function logout() {
  try {
    await getClient().POST('/api/auth/logout')
  } finally {
    tokenStore.set(null)
  }
}

/** Delete the signed-in profile for good, and what this app keeps of it (decision 223). An owner who
 * is not alone says who becomes the owner. */
export async function deleteMyProfile(current: string | null, newOwner: number | null) {
  try {
    await call(getClient().POST('/api/profiles/me/delete', { body: { current, new_owner_id: newOwner } }))
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405))
      throw new Error('This server is too old for that. Update it to Krill 0.7.3 or later first.', {
        cause: e,
      })
    throw e
  }
  try {
    await leaveServer(true)
  } finally {
    tokenStore.set(null)
  }
}

export async function me() {
  const user = await call(getClient().GET('/api/auth/me'))
  profileStore.set(user)
  return user
}
