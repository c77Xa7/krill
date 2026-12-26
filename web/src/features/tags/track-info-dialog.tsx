import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, type ReactNode } from 'react'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getTrack, type TrackDetail } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { formatDuration, plural, starsText } from '@/features/library/format'
import { MAX_SECONDS, axisTicks, fetchSpectrogram } from '@/features/tags/spectrogram'
import { COMMON, initialValues } from '@/features/tags/track-page'
import { useSettled } from '@/lib/settled'
import { cn } from '@/lib/utils'

type Row = [label: string, value: ReactNode]
const NUMBERS = new Set(['tracknumber', 'tracktotal', 'discnumber', 'disctotal'])
/** Shown in groups of their own, from the values Krill reads out of them. */
const ELSEWHERE = /^(replaygain_|r128_|musicbrainz_|acoustid_)/

const date = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : null)
const db = (n: number | null) => (n == null ? null : `${n > 0 ? '+' : ''}${n.toFixed(2)} dB`)
const of = (n: number | null, total: number | null) => (n == null ? null : total ? `${n} of ${total}` : n)
/** "catalog_number" as "Catalog number". */
const named = (key: string) => (key.charAt(0).toUpperCase() + key.slice(1)).replace(/_/g, ' ')

/** Everything known about a track, in groups; rows without a value are left out. */
export function trackFacts(t: TrackDetail): { title: string; rows: Row[]; mono?: boolean }[] {
  const tags = initialValues(t)
  const common = new Map(COMMON.map((f) => [f.key, f.label]))
  const p = t.personal
  const groups: { title: string; rows: Row[]; mono?: boolean }[] = [
    {
      title: 'Tags',
      rows: [
        ...COMMON.filter((f) => !NUMBERS.has(f.key)).map((f): Row => [f.label, tags[f.key]]),
        ['Track', of(t.track_no, t.track_total)],
        ['Disc', of(t.disc_no, t.disc_total)],
        ...Object.keys(tags)
          .filter((k) => !common.has(k) && !ELSEWHERE.test(k))
          .map((k): Row => [named(k), tags[k]]),
        ['Compilation', t.compilation && !tags.compilation && 'Yes'],
        ['Lyrics', t.has_lyrics && 'Yes'],
      ],
    },
    {
      title: 'File',
      rows: [
        [
          'Format',
          [...new Set([t.format.toUpperCase(), t.codec?.toUpperCase()])].filter(Boolean).join(' · '),
        ],
        ['Bitrate', t.bitrate && `${Math.round(t.bitrate / 1000)} kbps`],
        ['Sample rate', t.sample_rate && `${t.sample_rate / 1000} kHz`],
        ['Bit depth', t.bit_depth && `${t.bit_depth}-bit`],
        ['Channels', t.channels === 1 ? 'Mono' : t.channels === 2 ? 'Stereo' : t.channels],
        ['Length', t.duration && formatDuration(t.duration)],
        ['Size', `${(t.file_size / 1_048_576).toFixed(1)} MB`],
        ['Added', date(t.created_at)],
        ['Missing since', date(t.missing_since)],
        ['Path', t.relative_path],
      ],
    },
    {
      title: 'Listening',
      rows: [
        ['Rating', p.rating ? starsText(p.rating) : 'Not rated'],
        ['Loved', p.loved && 'Yes'],
        ['Played', plural(p.play_count, 'time')],
        ['Skipped', p.skip_count > 0 && plural(p.skip_count, 'time')],
        ['Last played', date(p.last_played)],
      ],
    },
    {
      title: 'ReplayGain',
      rows: [
        ['Track gain', db(t.rg_track_gain)],
        ['Track peak', t.rg_track_peak?.toFixed(3)],
        ['Album gain', db(t.rg_album_gain)],
        ['Album peak', t.rg_album_peak?.toFixed(3)],
      ],
    },
    {
      title: 'Identifiers',
      mono: true,
      rows: [
        ['Krill', t.id],
        ['Audio', t.audio_hash],
        ['MB recording', t.mb_recording_id],
        ['MB track', t.mb_track_id],
        ['MB release', t.mb_release_id],
        ['MB artist', t.mb_artist_id],
        ['MB album artist', t.mb_album_artist_id],
      ],
    },
  ]
  return groups
    .map((g) => ({ ...g, rows: g.rows.filter(([, v]) => v != null && v !== false && v !== '') }))
    .filter((g) => g.rows.length > 0)
}

/** More info in a track's menu: everything Krill knows about it, then its spectrogram. */
export function TrackInfoDialog({ trackId, onClose }: { trackId: number; onClose: () => void }) {
  const track = useQuery({ queryKey: ['track', trackId], queryFn: () => getTrack(trackId) })
  const ready = useSettled(`track-${trackId}`, track.isPending)
  const t = track.data
  return (
    <Dialog open={ready} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl overflow-y-auto">
        <div className="flex items-center gap-3 pr-10">
          <Cover kind="track" id={t?.has_art ? t.id : null} size={96} className="w-14 shrink-0" />
          <div className="min-w-0">
            <DialogTitle className="truncate pr-0">{t ? (t.title ?? t.file_name) : 'More Info'}</DialogTitle>
            <DialogDescription className="truncate">
              {t ? (t.artist ?? 'Unknown artist') : track.isError ? track.error.message : 'Loading…'}
            </DialogDescription>
          </div>
        </div>
        {t && (
          <>
            <div className="gap-x-8 text-[13px] sm:columns-2">
              {trackFacts(t).map((g) => (
                <section key={g.title} aria-label={g.title} className="mb-3 break-inside-avoid">
                  <h3 className="mb-0.5 border-b-2 border-outline/30 text-[13px] font-bold">{g.title}</h3>
                  <dl className="grid grid-cols-[6.5rem_1fr] gap-x-2 leading-snug">
                    {g.rows.map(([label, value]) => (
                      <div key={label} className="contents">
                        <dt className="py-0.5 text-muted-foreground">{label}</dt>
                        <dd
                          className={cn(
                            'min-w-0 py-0.5 wrap-anywhere whitespace-pre-line',
                            g.mono && 'font-mono text-[11px]',
                          )}
                        >
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
            <Spectrogram track={t} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

const HEIGHT = 360 // px: tall enough for every level's label at 44.1 kHz

function Spectrogram({ track: t }: { track: TrackDetail }) {
  const image = useQuery({
    queryKey: ['spectrogram', t.id],
    queryFn: ({ signal }) => fetchSpectrogram(t.id, signal),
    staleTime: Infinity, // the audio never changes under one id
    retry: false,
  })
  const url = useMemo(() => (image.data ? URL.createObjectURL(image.data) : null), [image.data])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  const ticks = axisTicks(t.sample_rate ?? 44100, HEIGHT)
  const long = (t.duration ?? 0) > MAX_SECONDS
  return (
    <section aria-label="Spectrogram" className="shrink-0">
      <h3 className="mb-3 text-[13px] font-bold">Spectrogram</h3>
      {image.isError ? (
        <p className="text-[13px] text-muted-foreground">Couldn’t draw it: {image.error.message}</p>
      ) : (
        <div className="grid grid-cols-[auto_1fr] gap-x-1.5 text-[10px] leading-none">
          <ul aria-label="Frequency, and the bitrate a cut-off there points to" className="relative w-24">
            {ticks.map((k) => (
              <li
                key={k.label}
                style={{ top: `${k.at * 100}%` }}
                className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
              >
                {k.label}
                {k.level && <span className="font-semibold"> ({k.level})</span>}
              </li>
            ))}
          </ul>
          <div
            style={{ height: HEIGHT }}
            className="relative flex items-center justify-center bg-black text-[13px] text-white"
          >
            {url ? (
              <img
                src={url}
                alt={`Spectrogram of ${t.title ?? t.file_name}`}
                className="absolute size-full"
              />
            ) : (
              'Drawing…'
            )}
            {ticks.map(
              (k) =>
                k.level && (
                  <span
                    key={k.label}
                    aria-hidden="true"
                    style={{ top: `${k.at * 100}%` }}
                    className="absolute inset-x-0 border-t border-dashed border-white/35"
                  />
                ),
            )}
          </div>
          <div className="col-start-2 mt-1.5 flex justify-between text-muted-foreground">
            <span>0:00</span>
            <span>{formatDuration(Math.min(t.duration ?? 0, MAX_SECONDS))}</span>
          </div>
        </div>
      )}
      <p className="mt-2 text-[12px] text-muted-foreground">
        {long && 'The first 10 minutes. '}The line where the colour stops hints at the real quality: an MP3
        loses everything above its bitrate’s line. It is an estimate, as some recordings have little up there
        to begin with.
      </p>
    </section>
  )
}
