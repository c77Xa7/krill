import { describe, expect, it } from 'vitest'

import type { Playlist } from '@/features/playlists/api'
import { sortPlaylists } from '@/features/playlists/playlists-page'

const p = (id: number, name: string, track_count: number, updated_at: string): Playlist => ({
  id,
  name,
  kind: 'manual',
  query: null,
  limit: null,
  track_count,
  folder_id: null,
  ranked: false,
  has_picture: false,
  cover_album_ids: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at,
})
const LISTS = [
  p(1, 'road trip', 3, '2026-03-01T00:00:00Z'),
  p(2, 'Ambient', 9, '2026-01-01T00:00:00Z'),
  p(3, 'Gym', 3, '2026-05-01T00:00:00Z'),
]

describe('sortPlaylists', () => {
  it('sorts by name ignoring case, or by count or date with ties by name', () => {
    const names = (f: Parameters<typeof sortPlaylists>[1], desc: boolean) =>
      sortPlaylists(LISTS, f, desc).map((x) => x.name)
    expect(names('name', false)).toEqual(['Ambient', 'Gym', 'road trip'])
    expect(names('track_count', false)).toEqual(['Gym', 'road trip', 'Ambient'])
    expect(names('updated_at', true)).toEqual(['Gym', 'road trip', 'Ambient'])
  })
})
