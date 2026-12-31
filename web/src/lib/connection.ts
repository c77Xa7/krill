import { createKrillClient, type KrillClient } from '@krill/api-client'

import { answer } from '@/features/local/server'

import { isAppShell, isDesktop, memoryStorage, type AccessKey } from './platform'
import { createStoredValue } from './store'

/** Server origin chosen at first launch, e.g. "https://krill.example.ts.net". */
export const serverUrlStore = createStoredValue<string | null>('krill.serverUrl', null)
/** That server's own ID, the same at each of its addresses; null until it has said so. */
export const serverIdStore = createStoredValue<string | null>('krill.serverId', null)
/** In place of a server's address: the app runs without one, for radio, mixes and new releases only
 * (PROJECT.md decision 210). No name under .invalid exists, so nothing can be sent there. */
export const LOCAL = 'https://this-device.invalid'
export const isLocal = () => serverUrlStore.get() === LOCAL
export const useLocal = () => serverUrlStore.use() === LOCAL

/** Session or device bearer token. In the Android and Windows apps it is a device token, kept in
 * the shell's secure storage and only mirrored here in memory (lib/native-session.ts). */
export const tokenStore = createStoredValue<string | null>(
  'krill.token',
  null,
  isAppShell() ? memoryStorage() : undefined,
)

/** The Cloudflare Access key for the saved server. Only the Android app has one: it is kept in the
 * app's secure storage and only mirrored here in memory (lib/native-session.ts). */
export const accessKeyStore = createStoredValue<AccessKey | null>('krill.accessKey', null, memoryStorage())

/** Turn what the user typed into an origin. Bare hosts default to HTTPS. */
export function normaliseServerUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('Enter the address of your Krill server.')
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new Error('That doesn’t look like a web address. Try something like https://krill.example.ts.net')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The address must start with https:// or http://')
  }
  return url.origin
}

export function isInsecure(url: string | null): boolean {
  return url?.startsWith('http:') ?? false
}

/** The page itself came over plain HTTP. The Windows app's own page (http://tauri.localhost) is
 * local, so there only the server address counts. */
export const pageIsHttp = (): boolean => window.location.protocol === 'http:' && !isDesktop()

/** The key from the two boxes, or null when both are empty. Cloudflare shows each value with its
 * header name in front, so that may be pasted too. */
export function parseAccessKey(id: string, secret: string): AccessKey | null {
  const clean = (v: string) => v.replace(/^\s*cf-access-client-(id|secret)\s*:/i, '').trim()
  const key = { id: clean(id), secret: clean(secret) }
  if (!key.id && !key.secret) return null
  if (!key.id || !key.secret) throw new Error('Enter both the Client ID and the Client Secret, or neither.')
  return key
}

function accessHeaders(key: AccessKey | null): Record<string, string> {
  return key ? { 'CF-Access-Client-Id': key.id, 'CF-Access-Client-Secret': key.secret } : {}
}

// Same-origin requests use relative URLs so the Vite dev proxy and the served app both work.
const clientBase = (url: string) => (url === window.location.origin ? '' : url)

/** For trying an address before it is saved: carries the key typed with it, and neither the token
 * nor the key of the server the app uses now. */
export const trialClient = (url: string, key: AccessKey | null): KrillClient =>
  createKrillClient({ baseUrl: clientBase(url), getHeaders: () => accessHeaders(key) })

const LIBRARY = /^\/api\/(albums|art|artists|tracks|labels|playlists)(\/|$)/
const LINK = /^\/api\/tracks\/\d+\/stream$/ // a POST, but it only makes a link
const PATIENCE = 20_000
const LINK_PATIENCE = 8_000 // the next tracks wait for it

/** Reading the library gives up after a while, and is then tried again: a phone that changed
 * network can leave a request waiting on a dead connection until the app is closed. */
export async function patientFetch(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  const link = LINK.test(pathname)
  const reads = request.method === 'GET' || pathname.endsWith('/query') || link
  if (!reads || !LIBRARY.test(pathname) || !AbortSignal.any) return fetch(request)
  const late = AbortSignal.timeout(link ? LINK_PATIENCE : PATIENCE)
  try {
    return await fetch(request, { signal: AbortSignal.any([request.signal, late]) })
  } catch (e) {
    throw late.aborted ? new Error('The server took too long to answer.') : e
  }
}

let onNoAnswer: (() => void) | undefined
/** Called whenever a request to the saved server gets no answer (Access's login page counts as none:
 * the web view may not read it). */
export const watchNoAnswer = (f: () => void) => void (onNoAnswer = f)

async function watchedFetch(request: Request): Promise<Response> {
  try {
    return await patientFetch(request)
  } catch (e) {
    if (!request.signal.aborted) onNoAnswer?.()
    throw e
  }
}

let cached: { baseUrl: string; client: KrillClient } | null = null

export function getClient(): KrillClient {
  const effective = clientBase(serverUrlStore.get() ?? '')
  if (cached?.baseUrl !== effective) {
    cached = {
      baseUrl: effective,
      client: createKrillClient({
        baseUrl: effective,
        getToken: tokenStore.get,
        fetch: effective === LOCAL ? answer : watchedFetch,
        getHeaders: () => accessHeaders(accessKeyStore.get()),
      }),
    }
  }
  return cached.client
}
