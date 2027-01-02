import type { Schemas } from '@krill/api-client'

import { createStoredValue } from '@/lib/store'
import { isNative, KrillPlayer } from '@/lib/platform'

import { outside } from './outside'
import { findReleases, releaseWindow, type LocalRelease } from './releases'
import { added, mixFields, readBackup, stationFields } from './static-backup'

/**
 * Krill without a server (PROJECT.md decision 210): radio, mixes and new releases, kept on this
 * device. The app's requests go to `answer` instead of a server, which gives the same shapes as
 * server/app/radio/router.py and server/app/library/releases.py, so the pages know no difference.
 */
type Station = Schemas['StationOut'] & {
  /** The station's own picture as a data: address, made small. */
  picture?: string
}
type Mix = Schemas['MixOut']

export const stationStore = createStoredValue<Station[]>('krill.local.stations', [])
export const mixStore = createStoredValue<Mix[]>('krill.local.mixes', [])
/** Whether the question to copy these to a server was answered (copy-offer.tsx); asked again after the
 * app was used without one. */
export const copyAnswered = createStoredValue<boolean>('krill.local.copyAnswered', false)
const settingsStore = createStoredValue<Record<string, unknown>>('krill.local.settings', {})
const releaseStore = createStoredValue<{ at: string | null; notes: string[]; items: LocalRelease[] }>(
  'krill.local.releases',
  { at: null, notes: [], items: [] },
)

export const LOCAL_ME: Schemas['UserOut'] = {
  id: 0,
  username: '',
  is_owner: false,
  access: 'read',
  sign_in: 'none',
}

class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const nextId = (rows: { id: number }[]) => rows.reduce((n, r) => Math.max(n, r.id), 0) + 1

/** Full storage must be said, not lost. */
function keep<T>(store: { set: (v: T) => void }, value: T) {
  try {
    store.set(value)
  } catch {
    throw new Refused(507, 'There is no room left to save this on the device.')
  }
}

/** For Android Auto, which runs without the web view. */
export function tellCar() {
  if (!isNative()) return
  void KrillPlayer.setLocal({
    stations: JSON.stringify(stationStore.get()),
    mixes: JSON.stringify(mixStore.get()),
  }).catch(() => undefined)
}

// --- stations and mixes -------------------------------------------------------------------

function httpUrl(value: unknown, message: string): string {
  try {
    const url = String(value).trim()
    if (/^https?:$/.test(new URL(url).protocol)) return url
  } catch {
    // falls through
  }
  throw new Refused(422, message)
}

function named(value: unknown, message: string): string {
  const name = String(value ?? '').trim()
  if (!name) throw new Refused(422, message)
  return name
}

/** Overnight hours wrap past midnight; equal ends mean all day (is_online on the server). */
export function onAir(s: Station, now = new Date()): boolean | null {
  if (s.always_live) return true
  const { live_from: from, live_to: to } = s
  if (!from || !to) return null
  const t = now.toLocaleTimeString('en-GB', {
    timeZone: s.time_zone ?? 'UTC',
    hour: '2-digit',
    minute: '2-digit',
  })
  if (from === to) return true
  return from < to ? from <= t && t < to : t >= from || t < to
}

function stations(): Station[] {
  const all = stationStore.get()
  const ranked = all
    .filter((s) => s.click_count != null)
    .sort((a, b) => (a.click_count ?? 0) - (b.click_count ?? 0))
  const tier = (s: Station) => {
    const at = ranked.indexOf(s)
    return at < 0 ? null : Math.min(5, Math.floor((at / ranked.length) * 5) + 1)
  }
  return all
    .map((s) => ({ ...s, tier: tier(s), online: onAir(s) }))
    .sort((a, b) => Number(b.favourite) - Number(a.favourite) || a.name.localeCompare(b.name))
}

function stationFrom(body: Schemas['StationIn'], old?: Station): Station {
  return {
    ...body,
    name: named(body.name, 'Enter a name.'),
    stream_url: httpUrl(body.stream_url, 'Use an http:// or https:// address'),
    id: old?.id ?? nextId(stationStore.get()),
    created_at: old?.created_at ?? new Date().toISOString(),
    tier: null,
    online: null,
    now_playing: null,
    picture: old?.picture,
    custom_image: !!old?.picture,
  }
}

/** A JPEG or PNG made small enough to keep a few hundred of them in the app's storage. */
async function smallPicture(base64: string): Promise<string> {
  const mime = base64.startsWith('iVBOR') ? 'image/png' : 'image/jpeg' // how every PNG starts
  try {
    const im = await createImageBitmap(await (await dataResponse(`data:${mime};base64,${base64}`)).blob())
    const scale = Math.min(1, 256 / Math.max(im.width, im.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(im.width * scale))
    canvas.height = Math.max(1, Math.round(im.height * scale))
    canvas.getContext('2d')?.drawImage(im, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL(mime, 0.85)
  } catch {
    throw new Refused(422, 'That file is not a readable image.')
  }
}

/** A data: address as an answer (the pages' rules let nothing fetch one). */
function dataResponse(url: string): Response {
  const [head, data] = url.split(',')
  return new Response(
    Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
    { headers: { 'Content-Type': head.slice('data:'.length).split(';')[0] } },
  )
}

export function sourceOf(url: string): Mix['source'] {
  const host = new URL(url).hostname
  const on = (site: string) => host === site || host.endsWith(`.${site}`)
  if (on('soundcloud.com')) return 'soundcloud'
  if (on('mixcloud.com')) return 'mixcloud'
  return on('youtube.com') || host === 'youtu.be' ? 'youtube' : 'other'
}

function mixes(): Mix[] {
  return [...mixStore.get()].sort(
    (a, b) =>
      Number(b.favourite) - Number(a.favourite) || b.created_at.localeCompare(a.created_at) || b.id - a.id,
  )
}

function mixFrom(body: Schemas['MixIn'], old?: Mix): Mix {
  const url = httpUrl(body.url, 'Enter the mix’s address')
  return {
    ...body,
    title: named(body.title, 'Enter a title.'),
    url,
    source: sourceOf(url),
    tracks: body.tracks?.filter((t) => t.artist || t.title) ?? [],
    id: old?.id ?? nextId(mixStore.get()),
    created_at: old?.created_at ?? new Date().toISOString(),
  }
}

/** The genres, moods or styles in use: without a server there is no list to manage. */
function terms(kind: Schemas['TermOut']['kind']): Schemas['TermOut'][] {
  const out = new Map<string, Schemas['TermOut']>()
  const count = (rows: (Station | Mix)[], what: 'stations' | 'mixes') => {
    for (const r of rows)
      for (const name of kind === 'genre' ? (r.genres ?? []) : [r[kind]])
        if (name) {
          const key = name.toLowerCase()
          const t = out.get(key) ?? { id: null, kind, name, stations: 0, mixes: 0, tracks: 0, listed: true }
          t[what]++
          out.set(key, t)
        }
  }
  count(stationStore.get(), 'stations')
  count(mixStore.get(), 'mixes')
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Adds what a STATIC backup holds, or updates what is here already: stations match by stream or Radio
 * Browser ID, mixes by address. All of it is saved at once, or nothing. */
async function importStatic(zip: Uint8Array<ArrayBuffer>): Promise<Schemas['StaticImportOut']> {
  const backup = await readBackup(zip).catch((e: Error) => {
    throw new Refused(422, e.message)
  })
  const kinds = ['genre', 'mood', 'style'] as const
  const known = () => kinds.reduce((n, kind) => n + terms(kind).length, 0)
  const before = known()
  const skipped: string[] = []
  const merge = <T extends { id: number; created_at: string }>(
    rows: Record<string, unknown>[],
    have: T[],
    read: (row: Record<string, unknown>) => { name: string; find: (x: T) => boolean; make: (old?: T) => T },
  ) => {
    const out = [...have]
    const n = { added: 0, updated: 0, skipped: 0 }
    for (const row of rows) {
      const { name, find, make } = read(row)
      const at = out.findIndex(find)
      try {
        const next = make(out[at])
        const when = added(row)
        if (when) next.created_at = when
        if (at < 0) out.push({ ...next, id: nextId(out) })
        else out[at] = next
        n[at < 0 ? 'added' : 'updated']++
      } catch (e) {
        n.skipped++
        skipped.push(`${name || 'An entry'}: ${(e as Error).message}`)
      }
    }
    return { out, n }
  }
  const s = merge<Station>(backup.stations, stationStore.get(), (row) => {
    const f = stationFields(row)
    const uuid = f.radio_browser_uuid
    return {
      name: f.name,
      find: (x) => x.stream_url === f.stream_url || (!!uuid && x.radio_browser_uuid === uuid),
      make: (old) => stationFrom({ ...old, ...f }, old),
    }
  })
  const m = merge<Mix>(backup.mixes, mixStore.get(), (row) => {
    const f = mixFields(row)
    return { name: f.title, find: (x) => x.url === f.url, make: (old) => mixFrom({ ...old, ...f }, old) }
  })
  const was = stationStore.get()
  keep(stationStore, s.out)
  try {
    keep(mixStore, m.out)
  } catch (e) {
    stationStore.set(was)
    throw e
  }
  tellCar()
  return {
    stations_added: s.n.added,
    stations_updated: s.n.updated,
    stations_skipped: s.n.skipped,
    mixes_added: m.n.added,
    mixes_updated: m.n.updated,
    mixes_skipped: m.n.skipped,
    terms_added: Math.max(0, known() - before),
    images_stored: 0,
    // shortcut: an import keeps only a picture's web address, so one that was a file on the phone is
    // not kept. Pass backup.pictures through smallPicture if people miss them.
    images_not_kept: backup.stations.filter(
      (r) => backup.pictures.has(String(r.id)) && !stationFields(r).image_url,
    ).length,
    skipped: skipped.slice(0, 50),
  }
}

// --- looking things up ----------------------------------------------------------------------

type RadioBrowserRow = Record<string, string | number | null | undefined>

async function searchRadioBrowser(q: URLSearchParams): Promise<Schemas['BrowserStation'][]> {
  const params = new URLSearchParams({
    limit: '30',
    hidebroken: 'true',
    order: 'clickcount',
    reverse: 'true',
  })
  for (const k of ['name', 'tag']) if (q.get(k)) params.set(k, q.get(k) ?? '')
  if (!params.has('name') && !params.has('tag')) return []
  let rows: RadioBrowserRow[]
  try {
    const r = await fetch(`https://all.api.radio-browser.info/json/stations/search?${params}`)
    if (!r.ok) throw new Error(String(r.status))
    rows = (await r.json()) as RadioBrowserRow[]
  } catch {
    throw new Refused(502, 'Radio Browser is not answering. Try again in a moment.')
  }
  const text = (v: RadioBrowserRow[string]) => String(v ?? '').trim() || null
  const num = (v: RadioBrowserRow[string]) =>
    v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v)
  return rows.flatMap((r) => {
    const stream = text(r.url_resolved) ?? text(r.url)
    const uuid = text(r.stationuuid)
    if (!stream || !uuid) return []
    return {
      uuid,
      name: (text(r.name) ?? stream).slice(0, 200),
      stream_url: stream,
      homepage: text(r.homepage),
      image_url: text(r.favicon),
      country_code: text(r.countrycode)?.slice(0, 2).toUpperCase() ?? null,
      language: text(r.language)?.slice(0, 60) ?? null,
      tags: String(r.tags ?? '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10),
      latitude: num(r.geo_lat),
      longitude: num(r.geo_long),
      bitrate: num(r.bitrate) || null,
      codec: text(r.codec),
      click_count: num(r.clickcount),
    }
  })
}

const OEMBED = {
  soundcloud: 'https://soundcloud.com/oembed',
  mixcloud: 'https://app.mixcloud.com/oembed/',
  youtube: 'https://www.youtube.com/oembed',
}

/** Without the tracking that apps add to a link they share. */
function plainLink(url: string): string {
  const u = new URL(url)
  for (const k of [...u.searchParams.keys()]) if (k === 'si' || k.startsWith('utm_')) u.searchParams.delete(k)
  return u.href
}

async function lookupMix(body: { url: string }): Promise<Schemas['MixLookup']> {
  let url = httpUrl(body.url, 'Enter the mix’s address.')
  const source = sourceOf(url)
  if (source === 'other') return { url, source }
  try {
    // What SoundCloud's app shares: it leads to the mix's own address.
    if (new URL(url).hostname === 'on.soundcloud.com') {
      const to = (await outside(url)).url
      if (sourceOf(to) === 'soundcloud') url = to
    }
    url = plainLink(url)
    const ask = `${OEMBED[source]}?${new URLSearchParams({ format: 'json', url })}`
    const data = JSON.parse((await outside(ask)).text) as Record<string, unknown>
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
    const artist = text(data.author_name)
    const title = text(data.title)
    const image = text(data.thumbnail_url) || text(data.image)
    return {
      url,
      source,
      title: (artist && title.endsWith(` by ${artist}`) ? title.slice(0, -artist.length - 4) : title) || null,
      artist: artist || null,
      image_url: /^https?:/.test(image) ? image : null,
      description: text(data.description).slice(0, 5000) || null,
    }
  } catch {
    throw new Refused(502, 'Could not read the mix’s details. Fill them in yourself.')
  }
}

// --- new releases ---------------------------------------------------------------------------

const inWindow = () => {
  const { start, end } = releaseWindow()
  return releaseStore.get().items.filter((r) => r.release_date >= start && r.release_date <= end)
}

function releasesInfo(): Schemas['ReleasesInfo'] {
  const items = inWindow()
  const { at, notes } = releaseStore.get()
  const genres = [...new Set(items.flatMap((r) => r.genre ?? []))].sort((a, b) => a.localeCompare(b))
  return { ...releaseWindow(), total: items.length, refreshed_at: at, notes, genres, refreshing: false }
}

export function filterReleases(all: LocalRelease[], q: URLSearchParams): Schemas['ReleasePage'] {
  const has = (value: string | null, part: string | null) =>
    !part || !!value?.toLowerCase().includes(part.toLowerCase())
  const text = q.get('q')
  const found = all.filter(
    (r) =>
      (has(r.title, text) || has(r.artist, text) || has(r.label, text)) &&
      has(r.label, q.get('label')) &&
      (!q.get('genre') || r.genre === q.get('genre')) &&
      (!q.get('kind') || r.kind === q.get('kind')) &&
      (!q.get('source') || r.sources.some((s) => s.source === q.get('source'))) &&
      r.release_date >= (q.get('start') || '') &&
      r.release_date <= (q.get('end') || '9999'),
  )
  const sort = q.get('sort')
  const field = sort === 'artist' || sort === 'title' ? sort : 'release_date'
  const way = q.get('desc') === 'false' ? 1 : -1
  found.sort((a, b) => way * a[field].localeCompare(b[field]) || a.artist.localeCompare(b.artist))
  const offset = Number(q.get('offset') ?? 0)
  const items = found.slice(offset, offset + Number(q.get('limit') ?? 60))
  const next = offset + items.length
  return { items, total: found.length, next_offset: next < found.length ? next : null }
}

let job: Schemas['JobOut'] | null = null

/** The job is done by the time it is answered: nothing runs behind the page here. */
async function refreshReleases(): Promise<Schemas['JobOut']> {
  const started = new Date().toISOString()
  const { items, notes } = await findReleases()
  if (!items.length) throw new Refused(502, notes[0] ?? 'No new releases found. Try again later.')
  const at = new Date().toISOString()
  keep(releaseStore, { at, notes, items })
  job = {
    id: (job?.id ?? 0) + 1,
    type: 'new_releases',
    status: 'done',
    progress: null,
    result: { releases: items.length, notes },
    error: null,
    cancel_requested: false,
    created_at: started,
    started_at: started,
    finished_at: at,
  }
  return job
}

// --- the requests ---------------------------------------------------------------------------

type Handler = (r: {
  id: number
  key: string
  query: URLSearchParams
  body: () => Promise<never>
  bytes: () => Promise<Uint8Array<ArrayBuffer>>
}) => unknown

function change<T extends { id: number }>(
  store: { get: () => T[]; set: (v: T[]) => void },
  id: number,
  to: (old: T) => T | null,
): T | undefined {
  const old = store.get().find((x) => x.id === id)
  if (!old) throw new Refused(404, 'It is not on this device any more.')
  const next = to(old)
  keep(
    store,
    store.get().flatMap((x) => (x.id === id ? (next ?? []) : x)),
  )
  tellCar()
  return next ?? undefined
}

function add<T>(store: { get: () => T[]; set: (v: T[]) => void }, row: T): T {
  keep(store, [...store.get(), row])
  tellCar()
  return row
}

const ROUTES: Record<string, Handler> = {
  'GET /api/health': () => ({ status: 'ok' }),
  'GET /api/auth/me': () => LOCAL_ME,
  'POST /api/auth/logout': () => undefined,
  'GET /api/me/settings': () => settingsStore.get(),
  'PUT /api/me/settings/:key': async ({ key, body }) => {
    const { value } = (await body()) as { value: unknown }
    keep(settingsStore, { ...settingsStore.get(), [key]: value })
    return settingsStore.get()
  },
  'GET /api/radio/stations': stations,
  'POST /api/radio/stations': async ({ body }) => add(stationStore, stationFrom(await body())),
  'PUT /api/radio/stations/:id': async ({ id, body }) => {
    const b = await body()
    return change(stationStore, id, (old) => stationFrom(b, old))
  },
  'DELETE /api/radio/stations/:id': ({ id }) => change(stationStore, id, () => null),
  'POST /api/radio/stations/:id/play': ({ id }) => {
    const s = stationStore.get().find((x) => x.id === id)
    if (!s) throw new Refused(404, 'No such station.')
    // shortcut: the stream itself, so a .pls or .m3u address does not play here as it does through a
    // server's relay, and there are no song titles. Read both in the app shells if they are missed.
    return { url: s.stream_url, cast_url: s.stream_url, expires_at: '9999-12-31T00:00:00Z' }
  },
  'GET /api/radio/stations/:id/now-playing': () => ({ title: null }),
  'GET /api/radio/stations/:id/image': ({ id }) => {
    const picture = stationStore.get().find((x) => x.id === id)?.picture
    if (!picture) throw new Refused(404, 'This station has no image Krill can show.')
    return dataResponse(picture)
  },
  'PUT /api/radio/stations/:id/image': async ({ id, body }) => {
    const { image_base64 } = (await body()) as Schemas['StationImageIn']
    const picture = await smallPicture(image_base64)
    change(stationStore, id, (old) => ({ ...old, picture, custom_image: true }))
  },
  'DELETE /api/radio/stations/:id/image': ({ id }) => {
    change(stationStore, id, (old) => ({ ...old, picture: undefined, custom_image: false }))
  },
  // Only stations have pictures here, and only Radio Browser lets a page search it for them.
  'POST /api/pictures/search': async ({ body }) => {
    const { query } = (await body()) as Schemas['SearchRequest']
    const found = new Map<string, Schemas['ImageResult']>()
    for (const { name, image_url: url } of await searchRadioBrowser(new URLSearchParams({ name: query })))
      if (url && /^https?:/.test(url) && !found.has(url))
        found.set(url, { url, thumb: url, title: name, source: 'Radio Browser' })
    return [...found.values()]
  },
  'GET /api/radio/search': ({ query }) => searchRadioBrowser(query),
  'POST /api/radio/import/static': async ({ bytes }) => importStatic(await bytes()),
  'GET /api/mixes': mixes,
  'POST /api/mixes': async ({ body }) => add(mixStore, mixFrom(await body())),
  'POST /api/mixes/lookup': async ({ body }) => lookupMix(await body()),
  'PUT /api/mixes/:id': async ({ id, body }) => {
    const b = await body()
    return change(mixStore, id, (old) => mixFrom(b, old))
  },
  'DELETE /api/mixes/:id': ({ id }) => change(mixStore, id, () => null),
  'GET /api/vocab': ({ query }) => terms((query.get('kind') ?? 'genre') as Schemas['TermOut']['kind']),
  'GET /api/soundcloud/feed/info': () => ({
    configured: false,
    total: 0,
    accounts: [],
    genres: [],
    refreshed_at: null,
    notes: [],
    refreshing: false,
  }),
  'GET /api/releases/info': releasesInfo,
  'GET /api/releases': ({ query }) => filterReleases(inWindow(), query),
  'POST /api/releases/refresh': refreshReleases,
  'GET /api/jobs/:id': ({ id }) => {
    if (job?.id !== id) throw new Refused(404, 'No such job.')
    return job
  },
}

/** Answers one of the app's requests from this device. */
export async function answer(request: Request): Promise<Response> {
  const { pathname, searchParams: query } = new URL(request.url)
  const last = decodeURIComponent(pathname.split('/').at(-1) ?? '')
  const isSetting = pathname.startsWith('/api/me/settings/')
  const path = isSetting ? '/api/me/settings/:key' : pathname.replace(/\/\d+(?=\/|$)/, '/:id')
  const id = Number(/\/(\d+)(?=\/|$)/.exec(pathname)?.[1])
  const handler = ROUTES[`${request.method} ${path}`]
  try {
    if (!handler) throw new Refused(404, 'This needs a Krill server.')
    const body = () => request.json() as Promise<never>
    const bytes = async () => new Uint8Array(await request.arrayBuffer())
    const data = await handler({ id, key: last, query, body, bytes })
    if (data instanceof Response) return data
    return data === undefined ? new Response(null, { status: 204 }) : Response.json(data)
  } catch (e) {
    const status = e instanceof Refused ? e.status : 500
    return Response.json({ detail: e instanceof Error ? e.message : String(e) }, { status })
  }
}
