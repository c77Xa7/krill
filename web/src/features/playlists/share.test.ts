import type { Album } from '@/features/library/api'

import type { Entry } from './api'
import { chartSize, chartText } from './chart'
import { albumList, trackList } from './share'

const album = (id: number, title: string, more: Partial<Album> = {}) =>
  ({ id, title, album_artist: 'KMRU', label: 'Touch', genre: null, has_art: true, ...more }) as Album
const entry = (title: string, albumId: number | null, artist = 'KMRU') =>
  ({ track: { title, artist, album: albumId && 'Kin', album_id: albumId, file_name: 'x.flac' } }) as Entry

const albums = [album(1, 'Kin'), album(2, 'In Lieu', { album_artist: 'Gi Gi', label: null })]
const entries = [entry('One', 1), entry('Loose', null), entry('Slow', 2, 'Gi Gi'), entry('Two', 1, 'Guest')]

it('lists albums, with their numbers in a ranked playlist', () => {
  expect(albumList(albums, false)).toBe('KMRU - Kin - Touch\nGi Gi - In Lieu')
  expect(albumList(albums, true)).toBe('1. KMRU - Kin - Touch\n2. Gi Gi - In Lieu')
})

it('lists tracks one a line, and under their numbered albums in a ranked playlist', () => {
  expect(trackList(entries, albums, false).split('\n')).toEqual([
    'One - KMRU - Kin - Touch',
    'Loose - KMRU',
    'Slow - Gi Gi - Kin',
    'Two - Guest - Kin - Touch',
  ])
  expect(trackList(entries, albums, true)).toBe(
    `1. KMRU - Kin - Touch
   One
   Two - Guest

2. Gi Gi - In Lieu
   Slow

Loose - KMRU`,
  )
})

it('writes an album’s label and genres under its name on the chart', () => {
  const a = album(1, 'Kin', { genre: 'Ambient; Drone' })
  expect(chartText(a, 3)).toEqual({ rank: '3. ', title: 'KMRU - Kin', detail: 'Touch - Ambient, Drone' })
  expect(chartText(albums[1], null)).toEqual({ rank: '', title: 'Gi Gi - In Lieu', detail: '' })
})

it('makes the chart five covers wide and as deep as it needs, within what a browser can draw', () => {
  const small = chartSize(1, 300)
  expect(chartSize(5, 300)).toEqual(small)
  expect(chartSize(6, 300).height).toBe(small.height + 183)
  expect(small.scale).toBe(2)
  const big = chartSize(600, 5000)
  expect(big.width).toBe(chartSize(1, 1100).width)
  expect(big.height * big.scale).toBeLessThanOrEqual(16_000)
})
