import { useMutation } from '@tanstack/react-query'
import { Play, Trash2, WifiOff } from 'lucide-react'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Notice } from '@/features/browse/parts'
import { plural } from '@/features/library/format'
import { playable, player } from '@/features/player'
import { RatingControl } from '@/features/tags/rating'
import { KrillPlayer, isNative, nativeNetwork, type DownloadedTrack, type DownloadList } from '@/lib/platform'

import { formatBytes, rateTrack, useDownloads, usePending } from './api'
import { BackToSettings } from '@/features/settings/section'
import { PageHeader } from '@/features/browse/parts'

type Collection = DownloadList['collections'][number]

const KEEP_GB = [1, 2, 5, 10, 20, 50]

const STATE: Record<DownloadedTrack['state'], string> = {
  queued: 'Waiting',
  downloading: 'Downloading',
  done: 'Downloaded',
  failed: 'Failed',
  paused: 'Paused',
  missing: 'Missing',
}

/**
 * What is on the phone (T11.3): storage used, Wi-Fi only, downloaded albums, playlists and tracks
 * to play and rate without a network, and removal. Works offline: everything comes from the
 * plugin, not the server.
 */
export function DownloadsPage() {
  const list = useDownloads()
  const pending = usePending()
  const online = nativeNetwork.use().online
  const wifi = useMutation({
    mutationFn: (wifiOnly: boolean) => KrillPlayer.setWifiOnly({ wifiOnly }),
    onError: (e) => toast.error(e.message),
  })
  const keep = useMutation({
    mutationFn: (bytes: number) => KrillPlayer.setKeepPlayed({ bytes }),
    onError: (e) => toast.error(e.message),
  })
  const removeAll = useMutation({
    mutationFn: async () => {
      if (!confirm('Remove every download from this phone? Your library on the server is not changed.'))
        return
      await KrillPlayer.removeAllDownloads()
    },
    onError: (e) => toast.error(e.message),
  })

  const header = (
    <PageHeader title="Downloads" actions={<BackToSettings />}>
      {!online && (
        <p className="flex items-center gap-2 text-[13px] font-semibold">
          <WifiOff className="size-4" aria-hidden="true" /> Offline: downloads play, the rest of the library
          comes back with the network.
        </p>
      )}
    </PageHeader>
  )
  if (!isNative())
    return (
      <>
        {header}
        <Notice title="Downloads are in the Android app">
          Download albums and playlists in Krill for Android to play them without a network.
        </Notice>
      </>
    )
  if (list.isPending) return header
  if (list.isError) return <Notice title="Couldn’t read the downloads">{list.error.message}</Notice>
  const d = list.data
  const byId = new Map(d.tracks.map((t) => [t.id, t]))

  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
        <section aria-label="Storage and settings" className="flex flex-col gap-3">
          <p className="font-mono text-[13px]">
            {formatBytes(d.bytes)} used · {formatBytes(d.freeBytes)} free on the phone
          </p>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              checked={d.wifiOnly}
              onChange={(e) => wifi.mutate(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--krill-accent)]"
            />
            <span>
              <span className="font-medium">Download over Wi-Fi only</span>
              <span className="block text-muted-foreground">
                Downloads wait for Wi-Fi instead of using mobile data.
              </span>
            </span>
          </label>
          <div className="flex max-w-sm flex-col gap-1.5">
            <Label htmlFor="keep-played">Keep played music</Label>
            <Select
              id="keep-played"
              aria-describedby="keep-played-help"
              value={d.keepPlayed}
              onChange={(e) => keep.mutate(Number(e.target.value))}
            >
              <option value={0}>Off</option>
              {KEEP_GB.map((n) => (
                <option key={n} value={n * 1e9}>
                  Up to {n} GB
                </option>
              ))}
            </Select>
            <p id="keep-played-help" className="text-[13px] text-muted-foreground">
              Tracks you play are downloaded too, so you can play them again without a network. The ones
              played longest ago make room for new ones. Choosing Off removes them.
            </p>
          </div>
          {d.waitingForNetwork && d.tracks.some((t) => t.state === 'queued') && (
            <p className="text-[13px] font-semibold">
              Waiting for {d.wifiOnly ? 'Wi-Fi' : 'a network'} to download.
            </p>
          )}
          {!!pending.data && (
            <p className="text-[13px] text-muted-foreground">
              {plural(pending.data, 'play or rating', 'plays and ratings')} waiting to be sent to the server.
            </p>
          )}
        </section>

        {d.collections.length === 0 ? (
          <Notice title="Nothing downloaded yet">
            Open an album or playlist and choose Download to play it without a network, here and in Android
            Auto.
          </Notice>
        ) : (
          <ul className="flex flex-col gap-3">
            {d.collections.map((c) => (
              <CollectionRow
                key={`${c.kind}/${c.id}`}
                c={c}
                tracks={c.tracks.flatMap((id) => byId.get(id) ?? [])}
              />
            ))}
          </ul>
        )}

        {d.collections.length > 0 && (
          <div>
            <Button variant="outline" size="sm" onClick={() => removeAll.mutate()}>
              <Trash2 aria-hidden="true" /> Remove all downloads
            </Button>
          </div>
        )}
      </div>
    </>
  )
}

function CollectionRow({ c, tracks }: { c: Collection; tracks: DownloadedTrack[] }) {
  const ready = tracks.filter((t) => t.state === 'done')
  const busy = tracks.find((t) => t.state === 'downloading')
  const remove = useMutation({
    mutationFn: () => KrillPlayer.removeDownloads({ collection: { kind: c.kind, id: c.id } }),
    onError: (e) => toast.error(e.message),
  })
  const kind = c.kind === 'album' ? 'Album' : c.kind === 'playlist' ? 'Playlist' : 'Tracks'
  return (
    <li className="rounded-lg border-2 border-outline bg-surface-raised p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{c.title}</p>
          <p className="truncate text-[13px] text-muted-foreground">
            {[kind, c.subtitle, `${ready.length} of ${plural(tracks.length, 'track')} downloaded`]
              .filter(Boolean)
              .join(' · ')}
            {busy && ` · ${Math.round(busy.progress)}%`}
          </p>
        </div>
        <div className="button-row">
          <Button
            size="sm"
            disabled={!ready.length}
            aria-label={`Play ${c.title}`}
            onClick={() => void player.playTracks(ready.map(playable))}
          >
            <Play aria-hidden="true" /> Play
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`Remove the download of ${c.title}`}
            title="Remove download"
            onClick={() => remove.mutate()}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </div>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-[13px] font-semibold">Tracks</summary>
        <ul className="mt-2 flex flex-col divide-y-2 divide-outline/30">
          {tracks.map((t) => (
            <TrackRow key={t.id} t={t} />
          ))}
        </ul>
      </details>
    </li>
  )
}

function TrackRow({ t }: { t: DownloadedTrack }) {
  const [rating, setRating] = useState(t.rating ?? null)
  const rate = useMutation({
    mutationFn: (value: number | null) => rateTrack(t.id, { rating: value }),
    onMutate: (value) => setRating(value),
    onSuccess: (how) =>
      how === 'queued' && toast.success('Rating saved on the phone; it goes to the server when it’s back.'),
    onError: (e) => toast.error(e.message),
  })
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{t.title ?? t.file_name}</p>
        <p className="truncate font-mono text-[11px] text-muted-foreground">
          {[t.artist, t.label, STATE[t.state]].filter(Boolean).join(' · ')}
        </p>
      </div>
      <RatingControl value={rating} onChange={(v) => rate.mutate(v)} />
    </li>
  )
}
