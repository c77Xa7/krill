import { ApiError } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

/** The server draws at most this much from the start (server/app/library/spectrogram.py). */
export const MAX_SECONDS = 600

export async function fetchSpectrogram(id: number, signal?: AbortSignal): Promise<Blob> {
  const res = await getClient().GET('/api/tracks/{track_id}/spectrogram', {
    params: { path: { track_id: id } },
    parseAs: 'blob',
    signal,
  })
  if (res.response.ok && res.data instanceof Blob) return res.data
  const detail = (res.error as { detail?: unknown } | undefined)?.detail
  throw new ApiError(typeof detail === 'string' ? detail : 'No spectrogram', res.response.status)
}

/** Where an encoder's own cut-off sits (kHz): 44.1 kHz lossless keeps everything up to 22.05, and
 * LAME, which made nearly every MP3, drops what is above these (measured with white noise). */
const LEVELS: [khz: number, level: string][] = [
  [22.05, 'FLAC'],
  [20.1, '320 kbps'],
  [18.7, '192 kbps'],
  [16.5, '128 kbps'],
  [19.4, '256 kbps'],
  [17.3, '160 kbps'],
  [15.2, '96 kbps'],
]
const PLAIN = [0, 10, 5, 30, 40, 60, 80]
const LINE = 11 // px a label needs

export type Tick = { label: string; level?: string; /** 0 at the top, 1 at the bottom. */ at: number }

/** The frequency axis of a spectrogram `height` px tall. Where labels would touch, the levels that
 * say the most (first in the lists above) stay. */
export function axisTicks(sampleRate: number, height: number): Tick[] {
  const top = sampleRate / 2000
  const wanted: [number, string?][] = [
    ...(LEVELS.some(([khz]) => khz === top) ? [] : [[top] as [number]]),
    ...LEVELS,
    ...PLAIN.map((khz): [number] => [khz]),
  ]
  const ticks: Tick[] = []
  for (const [khz, level] of wanted) {
    const at = 1 - khz / top
    if (at < 0 || ticks.some((t) => Math.abs(t.at - at) * height < LINE)) continue
    ticks.push({ label: `${Number(khz.toFixed(1))} kHz`, level, at })
  }
  return ticks.sort((a, b) => a.at - b.at)
}
