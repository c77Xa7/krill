import type { Schemas } from '@krill/api-client'

/**
 * Reads a backup zip of the STATIC radio app, which Krill replaces (PROJECT.md decision 215), when
 * there is no server to do it. The same rules as server/app/radio/static_import.py. What is in the
 * zip is not trusted: sizes are capped and every value is checked.
 */
type Row = Record<string, unknown>

export type StaticBackup = { stations: Row[]; mixes: Row[]; pictures: Set<string> }

const MAX_JSON = 20 * 1024 * 1024
const MAX_ITEMS = 20_000

const END = 0x06054b50
const ENTRY = 0x02014b50

/** One entry's text, read without unpacking the rest. */
async function unpack(zip: Uint8Array<ArrayBuffer>, v: DataView, at: number): Promise<string> {
  const method = v.getUint16(at + 10, true)
  const size = v.getUint32(at + 20, true)
  const local = v.getUint32(at + 42, true)
  const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
  let body = new Response(zip.slice(start, start + size)).body
  if (method === 8) body = body?.pipeThrough(new DecompressionStream('deflate-raw')) ?? null
  else if (method !== 0) throw new Error('unknown compression')
  const reader = body?.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let read = 0
  for (;;) {
    const part = await reader?.read()
    if (!part || part.done) return text + decoder.decode()
    read += part.value.length
    if (read > MAX_JSON) {
      await reader?.cancel()
      throw new Error('too large')
    }
    text += decoder.decode(part.value, { stream: true })
  }
}

/** Throws with a message to show when the file is not a STATIC backup. */
export async function readBackup(zip: Uint8Array<ArrayBuffer>): Promise<StaticBackup> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // The list of entries is at the end, before a comment of at most 65,535 bytes.
  let end = zip.length - 22
  const first = Math.max(0, end - 0xffff)
  while (end >= first && v.getUint32(end, true) !== END) end--
  if (end < first) throw new Error('This is not a zip file.')
  let data: unknown
  const pictures = new Set<string>()
  try {
    const entries = new Map<string, number>()
    let at = v.getUint32(end + 16, true)
    for (let left = v.getUint16(end + 10, true); left > 0; left--) {
      if (v.getUint32(at, true) !== ENTRY) throw new Error('damaged')
      const name = v.getUint16(at + 28, true)
      entries.set(new TextDecoder().decode(zip.subarray(at + 46, at + 46 + name)), at)
      at += 46 + name + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)
    }
    for (const n of entries.keys()) {
      const id = /^images\/([^/]+)\.[^./]+$/.exec(n)?.[1]
      if (id) pictures.add(id)
    }
    const json = entries.get('stations.json') ?? entries.get('mixes.json')
    if (json !== undefined) data = JSON.parse(await unpack(zip, v, json))
  } catch {
    throw new Error('This backup is damaged: Krill cannot read it.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('This is not a STATIC backup: it has no stations.json.')
  const rows = (key: string) => {
    const list = (data as Row)[key]
    if (!Array.isArray(list)) return []
    if (list.length > MAX_ITEMS) throw new Error(`The backup has more than ${MAX_ITEMS} ${key}.`)
    return list.filter((x): x is Row => !!x && typeof x === 'object')
  }
  return { stations: rows('stations'), mixes: rows('mixes'), pictures }
}

const str = (v: unknown, max = 2000) => (typeof v === 'string' && v.trim().slice(0, max)) || null
const num = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && v >= min && v <= max ? v : null
const web = (v: unknown) => (/^https?:\/\//i.test(str(v) ?? '') ? str(v) : null)
const time = (v: unknown) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(str(v) ?? '') ? str(v) : null)
const names = (v: unknown[]) => v.flatMap((x) => str(x, 100) ?? []).slice(0, 20)

/** STATIC's shown value: the override, else the source value. */
function pick(d: Row, name: string): unknown {
  const own = d[`${name}Override`]
  return own == null || (typeof own === 'string' && !own.trim()) ? d[`${name}Source`] : own
}

/** When it was added to STATIC. */
export function added(d: Row): string | null {
  const at = num(d.dateAddedEpochMillis, 1, 8.64e15)
  return at === null ? null : new Date(at).toISOString()
}

// Where most people live, in countries with several time zones.
const MAIN_ZONES: Record<string, string> = {
  AR: 'America/Argentina/Buenos_Aires',
  AU: 'Australia/Sydney',
  BR: 'America/Sao_Paulo',
  CA: 'America/Toronto',
  CL: 'America/Santiago',
  CN: 'Asia/Shanghai',
  DE: 'Europe/Berlin',
  ES: 'Europe/Madrid',
  ID: 'Asia/Jakarta',
  MX: 'America/Mexico_City',
  NZ: 'Pacific/Auckland',
  PT: 'Europe/Lisbon',
  RU: 'Europe/Moscow',
  UA: 'Europe/Kiev',
  US: 'America/New_York',
}

/** STATIC reads live hours in the time zone of the station's country. */
function zoneOf(country: string | null): string | null {
  if (!country) return null
  if (MAIN_ZONES[country]) return MAIN_ZONES[country]
  // Newer than TypeScript's own list; a method in newer browsers, a property in older ones.
  const at = new Intl.Locale(`und-${country}`) as { getTimeZones?: () => string[]; timeZones?: string[] }
  return (at.getTimeZones?.() ?? at.timeZones)?.[0] ?? null
}

export function stationFields(d: Row): Schemas['StationIn'] {
  const url = str(d.streamUrl)
  const code = str(pick(d, 'countryCode'))?.toUpperCase() ?? ''
  const country = /^[A-Z]{2}$/.test(code) ? code : null
  const zone = zoneOf(country)
  return {
    name: str(pick(d, 'name'), 200) ?? url ?? '',
    stream_url: url ?? '',
    homepage: web(d.websiteUrl),
    // A picture of the user's own is a file on the phone: then the one from the web.
    image_url: web(pick(d, 'image')) ?? web(d.imageSource),
    country_code: country,
    language: str(pick(d, 'language'), 60),
    latitude: num(pick(d, 'latitude'), -90, 90),
    longitude: num(pick(d, 'longitude'), -180, 180),
    bitrate: num(pick(d, 'bitrate'), 0, 10_000),
    description: str(d.descriptionOverride, 5000),
    favourite: d.isFavorite === true,
    genres: Array.isArray(d.genres) ? names(d.genres) : [],
    mood: str(d.mood, 100),
    style: str(d.style, 100),
    live_from: time(d.liveTimesFrom),
    live_to: time(d.liveTimesTo),
    always_live: d.is24x7 === true,
    radio_browser_uuid: str(d.radioBrowserUuid, 36),
    click_count: num(d.clickCountSnapshot, 0, Number.MAX_SAFE_INTEGER),
    ...(zone && { time_zone: zone }),
  }
}

export function mixFields(d: Row): Schemas['MixIn'] {
  const url = str(d.url)
  const day = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str(d.releasedDate) ?? '')
  const released = day && `${day[3]}-${day[2].padStart(2, '0')}-${day[1].padStart(2, '0')}`
  const real = released && new Date(`${released}T00:00:00Z`)
  return {
    url: url ?? '',
    title: str(d.fullTitle, 300) ?? str(d.mixTitle, 300) ?? url ?? '',
    artist: str(d.artist, 200),
    show: str(d.sourceRadio, 200),
    image_url: web(d.image),
    released: real && !Number.isNaN(+real) && real.toISOString().startsWith(released) ? released : null,
    favourite: d.isFavorite === true,
    genres: names((str(d.genre) ?? '').split(',')),
    mood: str(d.mood, 100),
    style: str(d.style, 100),
  }
}
