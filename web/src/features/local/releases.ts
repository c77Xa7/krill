import type { Schemas } from '@krill/api-client'

import { outside } from './outside'

/**
 * New releases without a server or a library (decision 210): what is new in Apple Music's album charts,
 * one chart per genre, and what MusicBrainz lists for the same two months. Neither needs a key.
 */
export type LocalRelease = Schemas['ReleaseOut']

// Apple's music genres: alternative, blues, classical, country, dance, electronic, hip-hop, jazz, metal,
// pop, R&B, reggae, rock, singer/songwriter, soundtrack and world.
const GENRES = [20, 2, 5, 6, 17, 7, 18, 11, 1153, 14, 15, 24, 21, 10, 16, 19]

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** A month either side of today, as on the server; the 31st becomes a shorter month's last day. */
export function releaseWindow(today = new Date()): { start: string; end: string } {
  const move = (n: number) => {
    const last = new Date(today.getFullYear(), today.getMonth() + n + 1, 0).getDate()
    return iso(new Date(today.getFullYear(), today.getMonth() + n, Math.min(today.getDate(), last)))
  }
  return { start: move(-1), end: move(1) }
}

interface AppleEntry {
  'im:name': { label: string }
  'im:artist': { label: string }
  'im:image'?: { label: string }[]
  'im:itemCount'?: { label: string }
  'im:releaseDate'?: { label: string }
  rights?: { label: string }
  id: { label: string }
  category?: { attributes: { label: string } }
}

export function fromApple(e: AppleEntry): Omit<LocalRelease, 'id'> {
  const title = e['im:name'].label
  const kind = / - (single|ep)$/i.exec(title)?.[1].toLowerCase() ?? 'album'
  return {
    title: title.replace(/ - (single|ep)$/i, ''),
    artist: e['im:artist'].label,
    release_date: e['im:releaseDate']?.label.slice(0, 10) ?? '',
    kind,
    genre: e.category?.attributes.label ?? null,
    // "℗ 2026 Warp Records" is the best Apple has for a label.
    label: e.rights?.label.replace(/^\W*(\(?[pc]\)?)?\W*(\d{4}\W+)?/i, '').trim() || null,
    track_count: Number(e['im:itemCount']?.label) || null,
    cover_url: e['im:image']?.at(-1)?.label.replace(/\/\d+x\d+bb\.\w+$/, '/600x600bb.jpg') ?? null,
    sources: [{ source: 'apple', url: e.id.label.split('?')[0] }],
    in_library: false,
  }
}

interface MbGroup {
  id: string
  title: string
  'first-release-date'?: string
  'primary-type'?: string
  'secondary-types'?: string[]
  'artist-credit'?: { name: string; joinphrase?: string }[]
}

export function fromMusicBrainz(g: MbGroup): Omit<LocalRelease, 'id'> {
  return {
    title: g.title,
    artist: g['artist-credit']?.map((a) => a.name + (a.joinphrase ?? '')).join('') ?? '',
    release_date: g['first-release-date'] ?? '',
    kind: g['secondary-types']?.includes('Compilation')
      ? 'compilation'
      : (g['primary-type']?.toLowerCase() ?? null),
    genre: null,
    label: null,
    track_count: null,
    cover_url: `https://coverartarchive.org/release-group/${g.id}/front-250`,
    sources: [{ source: 'musicbrainz', url: `https://musicbrainz.org/release-group/${g.id}` }],
    in_library: false,
  }
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(
      /[([][^)\]]*(deluxe|remaster|edition|expanded|anniversary|bonus|explicit|version)[^)\]]*[)\]]/g,
      '',
    )
    .replace(/[^\p{L}\p{N}]+/gu, '')

/** One row for each release with a full date in the window; the first of two keeps its details and
 * gets the other's link. */
export function mergeReleases(
  found: Omit<LocalRelease, 'id'>[],
  { start, end } = releaseWindow(),
): LocalRelease[] {
  const rows = new Map<string, LocalRelease>()
  for (const f of found) {
    if (!/^\d{4}-\d\d-\d\d$/.test(f.release_date) || f.release_date < start || f.release_date > end) continue
    const key = `${plain(f.artist)} ${plain(f.title)}`
    const old = rows.get(key)
    if (!old) rows.set(key, { ...f, sources: [...f.sources], id: rows.size + 1 })
    else if (!old.sources.some((s) => s.source === f.sources[0].source)) old.sources.push(...f.sources)
  }
  return [...rows.values()]
}

/** Whose charts to read: the device's own country, or the United States' when Apple has none there. */
async function chart(genre: number): Promise<Omit<LocalRelease, 'id'>[]> {
  const own = new Intl.Locale(navigator.language).region?.toLowerCase()
  for (const country of new Set([own ?? 'us', 'us'])) {
    const r = await fetch(`https://itunes.apple.com/${country}/rss/topalbums/limit=100/genre=${genre}/json`)
    if (!r.ok) continue
    const { feed } = (await r.json()) as { feed: { entry?: AppleEntry | AppleEntry[] } }
    return [feed.entry ?? []].flat().map(fromApple)
  }
  throw new Error('No chart')
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** MusicBrainz says 503 when it is busy, often only once. */
async function ask(url: string, tries = 3): Promise<string> {
  try {
    return (await outside(url)).text
  } catch (e) {
    if (tries <= 1) throw e
    await wait(2000)
    return ask(url, tries - 1)
  }
}

/** The hundred best matches out now, then the hundred still to come: MusicBrainz lists thousands. */
async function musicBrainz(): Promise<Omit<LocalRelease, 'id'>[]> {
  const { start, end } = releaseWindow()
  const today = iso(new Date())
  const out: Omit<LocalRelease, 'id'>[] = []
  for (const [from, to] of [
    [start, today],
    [today, end],
  ]) {
    if (out.length) await wait(1100) // one request a second, they ask
    const query = `status:official AND (primarytype:album OR primarytype:ep) AND firstreleasedate:[${from} TO ${to}]`
    const text = await ask(
      `https://musicbrainz.org/ws/2/release-group?${new URLSearchParams({ query, limit: '100', fmt: 'json' })}`,
    )
    out.push(
      ...((JSON.parse(text) as { 'release-groups'?: MbGroup[] })['release-groups'] ?? []).map(
        fromMusicBrainz,
      ),
    )
  }
  return out
}

export async function findReleases(): Promise<{ items: LocalRelease[]; notes: string[] }> {
  const [charts, mb] = await Promise.all([
    Promise.allSettled(GENRES.map(chart)),
    musicBrainz().catch(() => null),
  ])
  const apple = charts.flatMap((c) => (c.status === 'fulfilled' ? c.value : []))
  const notes = [
    ...(apple.length ? [] : ['Apple Music did not answer.']),
    ...(mb ? [] : ['MusicBrainz did not answer.']),
  ]
  return { items: mergeReleases([...apple, ...(mb ?? [])]), notes }
}
