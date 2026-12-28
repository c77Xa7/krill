/**
 * Offline downloads and changes made offline (T11.3, T11.4). Android only: the audio, the list of
 * what is downloaded and the queue of changes all live in the Kotlin plugin, so they work with no
 * server and with the web view closed. In a browser none of this is used.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { ApiError } from '@/features/auth/api'
import { setPersonal } from '@/features/library/api'
import { clientPrefs, devicePrefs, getDecisions } from '@/features/transcode/api'
import {
  KrillPlayer,
  isNative,
  type DownloadCollection,
  type DownloadList,
  type DownloadTrack,
  type KrillPlayerPlugin,
} from '@/lib/platform'

/** The fields a download keeps from any track row the UI has. */
export type DownloadRow = Omit<DownloadTrack, 'label'>

export function toDownloadRow(t: {
  id: number
  title?: string | null
  file_name: string
  artist?: string | null
  album?: string | null
  album_id?: number | null
  duration?: number | null
  has_art?: boolean
  format: string
  rating?: number | null
}): DownloadRow {
  return {
    id: t.id,
    title: t.title ?? null,
    file_name: t.file_name,
    artist: t.artist ?? null,
    album: t.album ?? null,
    album_id: t.album_id ?? null,
    duration: t.duration ?? null,
    has_art: t.has_art ?? false,
    format: t.format,
    rating: t.rating ?? null,
  }
}

export interface DownloadChoices {
  original: string
  /** null when the server would send every track as it is (transcoding off, or small files). */
  transcoded: string | null
  /** Labels per track for each choice. */
  labels: { original: Map<number, string>; transcoded: Map<number, string> }
}

/** What "Original" and "Transcoded" mean for these tracks, labelled with format and bitrate
 * (PROJECT.md 6.11). Asks the server, which starts nothing. */
export async function downloadChoices(ids: number[]): Promise<DownloadChoices> {
  const [orig, trans] = await Promise.all([
    getDecisions(ids, clientPrefs({ policy: 'never' })),
    getDecisions(ids, clientPrefs({ ...devicePrefs.get(), policy: 'always' })),
  ])
  const original = new Map(orig.map((d) => [d.track_id, d.label]))
  const transcoded = new Map(trans.map((d) => [d.track_id, d.label]))
  const changed = trans.filter((d) => d.transcoded)
  const one = ids.length === 1
  return {
    original: one ? (orig[0]?.label ?? 'Original') : 'Original files',
    transcoded: !changed.length
      ? null
      : one
        ? changed[0].label
        : `Transcoded to ${changed[0].label.split('→ ')[1] ?? 'a smaller format'} (${changed.length} of ${ids.length} tracks; the rest stay original)`,
    labels: { original, transcoded },
  }
}

export async function download(
  rows: DownloadRow[],
  transcoded: boolean,
  labels: DownloadChoices['labels'],
  collection?: DownloadCollection,
  plugin: KrillPlayerPlugin = KrillPlayer,
) {
  const pick = transcoded ? labels.transcoded : labels.original
  const tracks = rows.map((r) => ({ ...r, label: pick.get(r.id) ?? labels.original.get(r.id) ?? 'Original' }))
  await plugin.download({ tracks, transcoded, collection })
}

/** Everything downloaded, kept fresh by the plugin's `downloads` events. */
export function useDownloads() {
  const qc = useQueryClient()
  useEffect(() => {
    if (!isNative()) return
    const handle = KrillPlayer.addListener(
      'downloads',
      () => void qc.invalidateQueries({ queryKey: ['downloads'] }),
    )
    return () => void handle.then((h) => h.remove())
  }, [qc])
  return useQuery<DownloadList>({
    queryKey: ['downloads'],
    queryFn: () => KrillPlayer.getDownloads(),
    enabled: isNative(),
    staleTime: Infinity,
  })
}

/** Plays and rating changes not yet sent to the server. */
export function usePending() {
  const qc = useQueryClient()
  useEffect(() => {
    if (!isNative()) return
    const handle = KrillPlayer.addListener('pending', (e) => qc.setQueryData(['pending'], e.count))
    return () => void handle.then((h) => h.remove())
  }, [qc])
  return useQuery({
    queryKey: ['pending'],
    queryFn: async () => (await KrillPlayer.getPending()).count,
    enabled: isNative(),
  })
}

const AWAY = new Set([0, 502, 503, 504])
/** No answer, or a proxy's in place of the server's (520 to 530 are Cloudflare's). */
const outOfReach = (status: number) => AWAY.has(status) || (status >= 520 && status <= 530)

/**
 * Rate a track. Without a server on Android the change is queued with the time it was made and
 * sent later; the server keeps a newer change of its own (latest change wins, T11.4).
 * Returns 'saved' or 'queued'.
 */
export async function rateTrack(
  trackId: number,
  values: { rating?: number | null; loved?: boolean },
  plugin: KrillPlayerPlugin = KrillPlayer,
  native: boolean = isNative(),
): Promise<'saved' | 'queued'> {
  try {
    await setPersonal(trackId, values)
    return 'saved'
  } catch (e) {
    if (!native || !(e instanceof ApiError) || !outOfReach(e.status)) throw e
    await plugin.queueChange({ trackId, values, changedAt: new Date().toISOString() })
    return 'queued'
  }
}

export const formatBytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`
      : `${Math.round(n / 1e3)} kB`
