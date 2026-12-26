import { useMemo } from 'react'

import type { FilterGroup } from '@/features/library/api'
import { isNative } from '@/lib/platform'
import type { DownloadList } from '@/lib/platform'
import { createStoredValue } from '@/lib/store'

import { useDownloads } from './api'

const MAX_VALUES = 1000 // the server's limit for one "in" rule (app/library/query.py)

/** Filters matching these ids, as many as the server's limit asks for. */
export function idFilters(field: string, ids: number[]): FilterGroup[] {
  const out: FilterGroup[] = []
  for (let i = 0; i < ids.length; i += MAX_VALUES)
    out.push({
      op: 'and',
      rules: [{ field, op: 'in', value: null, values: ids.slice(i, i + MAX_VALUES) }],
    })
  return out
}

/** How many of each album's tracks are on the phone. */
export function albumCounts(tracks: DownloadList['tracks']): Map<number, number> {
  const counts = new Map<number, number>()
  for (const t of tracks)
    if (t.state === 'done' && t.album_id) counts.set(t.album_id, (counts.get(t.album_id) ?? 0) + 1)
  return counts
}

/** Whether every track of an album is on this phone: the tick on its cover. */
export function useAlbumDownloaded(): (album: { id: number; track_count: number }) => boolean {
  const tracks = useDownloads().data?.tracks
  const counts = useMemo(() => albumCounts(tracks ?? []), [tracks])
  return (a) => a.track_count > 0 && (counts.get(a.id) ?? 0) >= a.track_count
}

type Tab = 'albums' | 'artists' | 'tracks'
const store = createStoredValue<Partial<Record<Tab, boolean>>>('krill.downloadedOnly', {})

/** "Downloads only" in a tab's filters (Android): whether it is on, and the filter with it added.
 * Albums and artists match when one of their tracks is on the phone. */
export function useDownloadedOnly(tab: Tab) {
  const saved = store.use()
  const tracks = useDownloads().data?.tracks
  const on = isNative() && !!saved[tab]
  const mine = useMemo<FilterGroup | null>(() => {
    if (!on) return null
    const ids = (tracks ?? []).filter((t) => t.state === 'done').map((t) => t.id)
    // No track has id 0: nothing downloaded matches nothing.
    return { op: 'or', rules: idFilters('id', ids.length ? ids : [0]) }
  }, [on, tracks])
  return {
    on,
    set: (value: boolean) => store.set({ ...store.get(), [tab]: value }),
    add: (filter: FilterGroup | null): FilterGroup | null =>
      mine ? { op: 'and', rules: filter ? [filter, mine] : [mine] } : filter,
  }
}
