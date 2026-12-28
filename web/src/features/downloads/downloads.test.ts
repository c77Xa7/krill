import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/features/auth/api'
import type { KrillPlayerPlugin } from '@/lib/platform'

import { download, downloadChoices, formatBytes, rateTrack, toDownloadRow } from './api'

const setPersonal = vi.fn()
const getDecisions = vi.fn()

vi.mock('@/features/library/api', () => ({ setPersonal: (...a: unknown[]) => setPersonal(...a) }))
vi.mock('@/features/transcode/api', () => ({
  getDecisions: (...a: unknown[]) => getDecisions(...a),
  clientPrefs: (p: object) => ({ ...p, metered: false }),
  devicePrefs: { get: () => ({ policy: 'mobile', format: 'opus', bitrate: 160 }) },
}))

const row = (id: number) =>
  toDownloadRow({ id, title: `Song ${id}`, file_name: `${id}.flac`, format: 'flac', has_art: true })

function fakePlugin() {
  return {
    download: vi.fn(async () => {}),
    queueChange: vi.fn(async () => {}),
  } as unknown as KrillPlayerPlugin & {
    download: ReturnType<typeof vi.fn>
    queueChange: ReturnType<typeof vi.fn>
  }
}

beforeEach(() => {
  setPersonal.mockReset()
  getDecisions.mockReset()
})

describe('download choices (T11.3)', () => {
  it('labels original and transcoded, with the device format for the transcode', async () => {
    getDecisions.mockImplementation(async (ids: number[], prefs: { policy: string; format?: string }) =>
      ids.map((id) =>
        prefs.policy === 'never'
          ? { track_id: id, transcoded: false, label: 'Original · FLAC 16/44.1' }
          : id === 2
            ? { track_id: id, transcoded: false, label: 'Original · MP3 128 kbps' }
            : { track_id: id, transcoded: true, label: 'Transcoded · FLAC → Opus 160 kbps' },
      ),
    )
    const c = await downloadChoices([1, 2, 3])
    expect(getDecisions.mock.calls[1][1]).toMatchObject({ policy: 'always', format: 'opus', bitrate: 160 })
    expect(c.original).toBe('Original files')
    expect(c.transcoded).toBe('Transcoded to Opus 160 kbps (2 of 3 tracks; the rest stay original)')

    const plugin = fakePlugin()
    await download([row(1), row(2)], true, c.labels, { kind: 'album', id: 9, title: 'Album' }, plugin)
    expect(plugin.download).toHaveBeenCalledWith({
      tracks: [
        expect.objectContaining({ id: 1, label: 'Transcoded · FLAC → Opus 160 kbps' }),
        expect.objectContaining({ id: 2, label: 'Original · MP3 128 kbps' }),
      ],
      transcoded: true,
      collection: { kind: 'album', id: 9, title: 'Album' },
    })
  })

  it('offers only the original when nothing would be transcoded', async () => {
    getDecisions.mockResolvedValue([{ track_id: 1, transcoded: false, label: 'Original · MP3 128 kbps' }])
    const c = await downloadChoices([1])
    expect(c).toMatchObject({ original: 'Original · MP3 128 kbps', transcoded: null })
  })
})

describe('rating offline (T11.4)', () => {
  it('saves on the server when it is reachable', async () => {
    setPersonal.mockResolvedValue({})
    const plugin = fakePlugin()
    expect(await rateTrack(1, { rating: 80 }, plugin, true)).toBe('saved')
    expect(plugin.queueChange).not.toHaveBeenCalled()
  })

  it('queues the change with its time on the phone when the server is out of reach', async () => {
    setPersonal.mockRejectedValue(new ApiError('Couldn’t reach the server.', 0))
    const plugin = fakePlugin()
    const before = Date.now()
    expect(await rateTrack(1, { rating: 60 }, plugin, true)).toBe('queued')
    const sent = plugin.queueChange.mock.calls[0][0] as { trackId: number; values: object; changedAt: string }
    expect(sent).toMatchObject({ trackId: 1, values: { rating: 60 } })
    expect(Date.parse(sent.changedAt)).toBeGreaterThanOrEqual(before - 1000)
  })

  it('queues it too when a proxy answers for a server that is down', async () => {
    const plugin = fakePlugin()
    for (const status of [502, 503, 504, 521, 530]) {
      setPersonal.mockRejectedValue(new ApiError(`Request failed (${status}).`, status))
      expect(await rateTrack(1, { rating: 60 }, plugin, true)).toBe('queued')
    }
    setPersonal.mockRejectedValue(new ApiError('Request failed (500).', 500))
    await expect(rateTrack(1, { rating: 60 }, plugin, true)).rejects.toThrow()
    expect(plugin.queueChange).toHaveBeenCalledTimes(5)
  })

  it('does not queue what the server refused, or anything in a browser', async () => {
    const plugin = fakePlugin()
    setPersonal.mockRejectedValue(new ApiError('Read-only mode', 409))
    await expect(rateTrack(1, { rating: 60 }, plugin, true)).rejects.toThrow('Read-only')
    setPersonal.mockRejectedValue(new ApiError('Couldn’t reach the server.', 0))
    await expect(rateTrack(1, { rating: 60 }, plugin, false)).rejects.toThrow()
    expect(plugin.queueChange).not.toHaveBeenCalled()
  })
})

it('formats storage sizes', () => {
  expect(formatBytes(1_500_000_000)).toBe('1.5 GB')
  expect(formatBytes(2_500_000)).toBe('2.5 MB')
  expect(formatBytes(250_000_000)).toBe('250 MB')
  expect(formatBytes(4_000)).toBe('4 kB')
})
