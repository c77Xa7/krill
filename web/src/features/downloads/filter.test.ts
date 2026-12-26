import { describe, expect, it } from 'vitest'

import type { DownloadedTrack } from '@/lib/platform'

import { albumCounts, idFilters } from './filter'

const track = (id: number, album_id: number, state: DownloadedTrack['state']) =>
  ({ id, album_id, state }) as DownloadedTrack

describe('downloaded filter', () => {
  it('counts only the finished tracks of each album', () => {
    const counts = albumCounts([
      track(1, 7, 'done'),
      track(2, 7, 'done'),
      track(3, 7, 'queued'),
      track(4, 8, 'failed'),
    ])
    expect([...counts]).toEqual([[7, 2]])
  })

  it('splits ids into rules the server accepts', () => {
    const ids = Array.from({ length: 2300 }, (_, i) => i + 1)
    const rules = idFilters('id', ids).map((g) => g.rules?.[0] as { values: number[] })
    expect(rules.map((r) => r.values.length)).toEqual([1000, 1000, 300])
    expect(rules.flatMap((r) => r.values)).toEqual(ids)
  })
})
