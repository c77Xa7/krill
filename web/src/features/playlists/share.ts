/** A playlist's albums or tracks as lines of text, to copy. */
import type { Album } from '@/features/library/api'
import type { Entry } from '@/features/playlists/api'

/** "Album artist - Album title - Label", leaving out what is not known. */
const line = (...parts: (string | null | undefined)[]) => parts.filter((v) => v?.trim()).join(' - ')

const albumLine = (a: Album, rank: number | null) =>
  `${rank === null ? '' : `${rank}. `}${line(a.album_artist, a.title, a.label)}`

export const albumList = (albums: Album[], ranked: boolean) =>
  albums.map((a, i) => albumLine(a, ranked ? i + 1 : null)).join('\n')

/** One line a track; a ranked playlist (decision 243) has its tracks under their numbered album. */
export function trackList(entries: Entry[], albums: Album[], ranked: boolean) {
  const tracks = entries.map((e) => e.track)
  const title = (t: Entry['track']) => t.title ?? t.file_name
  const label = new Map(albums.map((a) => [a.id, a.label]))
  const full = (t: Entry['track']) =>
    line(title(t), t.artist, t.album, t.album_id ? label.get(t.album_id) : null)
  if (!ranked) return tracks.map(full).join('\n')
  const groups = albums.map((a, i) =>
    [
      albumLine(a, i + 1),
      ...tracks
        .filter((t) => t.album_id === a.id)
        .map((t) => `   ${line(title(t), t.artist === a.album_artist ? null : t.artist)}`),
    ].join('\n'),
  )
  const loose = tracks.filter((t) => !t.album_id || !label.has(t.album_id))
  return [...groups, ...(loose.length ? [loose.map(full).join('\n')] : [])].join('\n\n')
}
