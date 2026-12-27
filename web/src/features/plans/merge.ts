/** Why several albums are not one, for the Merge dialog. The rules are the server's
 * (app/library/grouping.py): album title, album artist, and different MusicBrainz releases. */

type Rows = { tags: Record<string, string[]> }[]
type Album = { title: string; album_artist: string; track_count: number }

/** One value and the albums (1, 2, …) that have it: null when an album's own tracks differ, with what
 * they have in `mixed`. */
export type Difference = { albums: number[]; value: string | null; mixed?: string; shownAs?: string }

// Not the track's own name and number: those are never one value for all.
const COMPARED = ['artist', 'albumartist', 'album', 'label', 'genre', 'discnumber', 'date', 'comment', 'musicbrainz_albumid'] // prettier-ignore

const valuesOf = (rows: Rows, key: string) => [...new Set(rows.map((r) => (r.tags[key] ?? []).join('; ')))]

/** The value all tracks share ('; '-joined), or null when they disagree. */
export function sharedValue(rows: Rows, key: string): string | null {
  const values = valuesOf(rows, key)
  return values.length > 1 ? null : (values[0] ?? '')
}

/** An album's differing values in short: "2018, 2019, empty". */
function mixedValues(rows: Rows, key: string): string | undefined {
  const values = valuesOf(rows, key)
  if (values.length < 2) return undefined
  const shown = values.slice(0, 3).map((v) => v || 'empty')
  return shown.join(', ') + (values.length > 3 ? ` and ${values.length - 3} more` : '')
}

/** Whether it is a compilation: true, false, or null when only some tracks say so. */
export function compilationOf(rows: Rows): boolean | null {
  const on = rows.filter((r) => ['1', 'true'].includes((r.tags.compilation?.[0] ?? '').toLowerCase()))
  return on.length === 0 ? false : on.length === rows.length ? true : null
}

const YES_NO = (v: boolean | null) => (v === null ? null : v ? 'Yes' : 'No')
const same = (values: unknown[]) => new Set(values).size <= 1
function mostCommon(values: string[]): string | undefined {
  const count = (v: string) => values.filter((x) => x === v).length
  return [...new Set(values)].sort((a, b) => count(b) - count(a))[0]
}
/** "2/10" is track 2. */
const number = (v: string | undefined) => parseInt(v ?? '', 10)

/** Which tags differ from album to album, and which of those keep the albums apart, with the value
 * the biggest album has. `rowsOf` holds each album's tracks, in the order of `albums`. */
export function compareAlbums(albums: Album[], rowsOf: Rows[]) {
  const rows = rowsOf.flat()
  const biggest = albums.reduce((a, b) => (b.track_count > a.track_count ? b : a))
  const big = rowsOf[albums.indexOf(biggest)]
  // A stray ID inside an album never split it, so only each album's main one counts.
  const releases = rowsOf.map((r) => mostCommon(r.flatMap((t) => t.tags.musicbrainz_albumid ?? [])))

  const apart: Record<string, string> = {}
  if (sharedValue(rows, 'album') === null) apart.album = sharedValue(big, 'album') || biggest.title
  const artist = sharedValue(rows, 'albumartist')
  if (artist === null || (!artist && !same(albums.map((a) => a.album_artist))))
    apart.albumartist = sharedValue(big, 'albumartist') || biggest.album_artist
  const ids = releases.flatMap((r) => r ?? [])
  if (!same(ids)) apart.musicbrainz_albumid = releases[albums.indexOf(biggest)] ?? ids[0]

  const differ: Record<string, Difference[]> = {}
  const add = (key: string, values: (string | null)[], shownAs?: string[]) => {
    const mixed = rowsOf.map((r) => (key === 'compilation' ? undefined : mixedValues(r, key)))
    if (same(values) && same(mixed) && same(shownAs ?? [])) return
    const found = new Map<string, Difference>()
    values.forEach((value, i) => {
      const shown = value ? undefined : shownAs?.[i]
      const k = JSON.stringify([value, mixed[i], shown])
      const seen = found.get(k)
      if (seen) seen.albums.push(i + 1)
      else found.set(k, { albums: [i + 1], value, mixed: mixed[i], shownAs: shown })
    })
    differ[key] = [...found.values()]
  }
  for (const key of COMPARED)
    add(
      key,
      rowsOf.map((r) => sharedValue(r, key)),
      key === 'albumartist'
        ? albums.map((a) => a.album_artist)
        : key === 'album'
          ? albums.map((a) => a.title)
          : undefined,
    )
  add(
    'compilation',
    rowsOf.map((r) => YES_NO(compilationOf(r))),
  )

  const places = rows
    .filter((r) => number(r.tags.tracknumber?.[0]))
    .map((r) => `${number(r.tags.discnumber?.[0]) || 1}/${number(r.tags.tracknumber[0])}`)
  return { apart, differ, sameNumbers: new Set(places).size < places.length }
}
