import { describe, expect, it } from 'vitest'

import { matches, noFilter } from '@/features/radio/collection'
import type { Station } from '@/features/radio/api'
import type { ListField } from '@/features/radio/filter'
import { formatTime, parseTime } from '@/features/radio/mix-dialog'
import { pickStation, streamUrl } from '@/features/radio/radio-player'
import { linkIn } from '@/features/radio/shared-mix'
import { summary } from '@/features/radio/static-import-section'
import { accessKeyStore } from '@/lib/connection'

describe('STATIC import summary', () => {
  it('counts each kind and mentions images it did not keep', () => {
    const r = {
      stations_added: 2,
      stations_updated: 1,
      stations_skipped: 1,
      mixes_added: 1,
      mixes_updated: 0,
      mixes_skipped: 0,
      terms_added: 1,
      images_stored: 21,
      images_not_kept: 0,
      skipped: [],
    }
    expect(summary(r)).toEqual([
      '4 stations: 2 added, 1 updated, 1 skipped',
      '1 mix: 1 added, 0 updated, 0 skipped',
      '1 new genre, mood or style',
      '21 station images stored',
    ])
    expect(summary({ ...r, images_not_kept: 2 })[4]).toMatch(/^2 station images not kept: not a readable/)
    expect(summary({ ...r, images_not_kept: 2 }, true)[3]).toMatch(
      /^2 station images not kept: without a server/,
    )
  })
})

describe('shuffling stations', () => {
  const s = (id: number, online: boolean | null = null) => ({ id, online }) as Station
  it('never picks the one playing, nor one off air while others are on', () => {
    for (let i = 0; i < 50; i++) expect(pickStation([s(1), s(2, false), s(3)], 1)?.id).toBe(3)
    expect(pickStation([s(1), s(2, false)], 1)?.id).toBe(2)
    expect(pickStation([s(1)], 1)).toBeUndefined()
  })
})

describe('shared text', () => {
  it('finds the link, alone or after a title', () => {
    expect(linkIn('https://on.soundcloud.com/AbC')).toBe('https://on.soundcloud.com/AbC')
    expect(linkIn('Listen to Late Set: https://www.mixcloud.com/dj/late/.')).toBe(
      'https://www.mixcloud.com/dj/late/',
    )
    expect(linkIn('no link here')).toBeNull()
  })
})

describe('tracklist times', () => {
  it('reads h:mm:ss, m:ss and bare minutes, and refuses anything else', () => {
    expect(parseTime('1:02:03')).toBe(3723)
    expect(parseTime('62:03')).toBe(3723)
    expect(parseTime('45')).toBe(2700)
    expect(parseTime(' ')).toBeNull()
    expect(parseTime('1h2m')).toBeNull()
  })
  it('writes them back', () => {
    expect(formatTime(3723)).toBe('1:02:03')
    expect(formatTime(90)).toBe('1:30')
    expect(formatTime(null)).toBe('')
  })
})

describe('collection filter', () => {
  const item = { favourite: false, genres: ['Deep House'] }
  const fields: ListField<typeof item>[] = [
    { id: 'genre', label: 'Genre', kind: 'text', value: (x) => x.genres },
  ]
  const genre = (value: string) => ({
    ...noFilter,
    group: { op: 'and' as const, rules: [{ field: 'genre', op: 'eq' as const, value }] },
  })
  it('matches rules case-insensitively, favourites and text', () => {
    expect(matches(genre('deep house'), fields, item)).toBe(true)
    expect(matches(genre('Techno'), fields, item)).toBe(false)
    expect(matches({ ...noFilter, favourites: true }, fields, item)).toBe(false)
    expect(matches({ ...noFilter, text: 'fm' }, fields, item, 'Test FM', null)).toBe(true)
    expect(matches({ ...noFilter, text: 'jazz' }, fields, item, 'Test FM')).toBe(false)
  })
})

describe('station map tiles', () => {
  it('send the site origin as referer, which OpenStreetMap requires', async () => {
    const { TILE_OPTIONS } = await import('@/features/radio/station-map')
    expect(TILE_OPTIONS.referrerPolicy).toBe('strict-origin')
  })
})

describe('the station stream', () => {
  it('plays the public signed link only behind Cloudflare Access', () => {
    expect(streamUrl('/api/x', 'https://k.example/s/cast/x')).toBe('/api/x')
    accessKeyStore.set({ id: 'i', secret: 's' })
    expect(streamUrl('/api/x', 'https://k.example/s/cast/x')).toBe('https://k.example/s/cast/x')
    expect(streamUrl('/api/x', undefined)).toBe('/api/x')
    accessKeyStore.set(null)
  })
})
