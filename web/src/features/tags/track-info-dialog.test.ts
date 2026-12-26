import { expect, it } from 'vitest'

import type { TrackDetail } from '@/features/library/api'
import { trackFacts } from '@/features/tags/track-info-dialog'

it('leaves out what is not known, and groups that are empty', () => {
  const groups = trackFacts({
    id: 7,
    title: 'Carrier',
    tags: {},
    track_no: 3,
    track_total: 12,
    format: 'flac',
    codec: 'flac',
    bitrate: 903_400,
    sample_rate: 44_100,
    channels: 2,
    duration: 61,
    file_size: 2_097_152,
    relative_path: 'A/B/03.flac',
    personal: { rating: null, loved: false, play_count: 1, skip_count: 0, last_played: null },
  } as unknown as TrackDetail)
  const file = Object.fromEntries(groups.find((g) => g.title === 'File')?.rows ?? [])
  expect(file).toMatchObject({
    Format: 'FLAC',
    Bitrate: '903 kbps',
    'Sample rate': '44.1 kHz',
    Size: '2.0 MB',
  })
  expect(file).not.toHaveProperty('Bit depth')
  expect(groups.find((g) => g.title === 'Tags')?.rows).toContainEqual(['Track', '3 of 12'])
  expect(groups.find((g) => g.title === 'Listening')?.rows).toContainEqual(['Played', '1 time'])
  expect(groups.map((g) => g.title)).not.toContain('ReplayGain')
})
