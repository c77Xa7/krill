import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { Segmented } from '@/components/ui/segmented'
import { call } from '@/features/auth/api'
import { LoadMore, Notice, PageHeader } from '@/features/browse/parts'
import { Cover, TrackArt } from '@/features/library/cover'
import { plural } from '@/features/library/format'
import { playable, player } from '@/features/player'
import { MoreMenu, trackActions } from '@/features/shell/item-actions'
import { getClient } from '@/lib/connection'
import type { Schemas } from '@krill/api-client'

type Track = Schemas['TrackRow']

const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '365', label: 'Year' },
  { value: 'all', label: 'All time' },
] as const
type Period = (typeof PERIODS)[number]['value']

const PAGE = 50

/** What this profile played: how much, what most, and every play, newest first. */
export function PlayHistoryPage() {
  const [period, setPeriod] = useState<Period>('30')
  const stats = useQuery({
    queryKey: ['plays', 'stats', period],
    queryFn: () =>
      call(
        getClient().GET('/api/plays/stats', {
          params: { query: period === 'all' ? {} : { days: Number(period) } },
        }),
      ),
    placeholderData: (prev) => prev,
  })
  const recent = useInfiniteQuery({
    queryKey: ['plays', 'recent'],
    queryFn: ({ pageParam }) =>
      call(getClient().GET('/api/plays', { params: { query: { limit: PAGE, before: pageParam } } })),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.items.length === PAGE ? last.items[PAGE - 1].id : undefined),
  })
  const plays = recent.data?.pages.flatMap((p) => p.items) ?? []
  const s = stats.data
  const failed = stats.error ?? recent.error
  return (
    <>
      <PageHeader
        title="Play History"
        description="What you played in Krill. A play counts after half the track or four minutes."
      />
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto p-6 max-md:p-4">
        {failed && <Notice title="Couldn’t load your plays">{failed.message}</Notice>}
        {recent.isSuccess && !plays.length && (
          <Notice title="Nothing played yet">
            Play something and it is listed here. Play counts from your files or MusicBee have no dates, so
            they are not.
          </Notice>
        )}
        {s && plays.length > 0 && (
          <>
            <section aria-label="Totals" className="flex flex-col items-start gap-4">
              <Segmented
                label="Period"
                options={PERIODS.map((p) => ({ value: p.value, label: p.label }))}
                value={period}
                onChange={setPeriod}
              />
              <dl className="grid w-full grid-cols-3 gap-3">
                <Total name="Plays" value={s.plays.toLocaleString()} />
                <Total name="Listening" value={listening(s.seconds)} />
                <Total name="Tracks" value={s.tracks.toLocaleString()} />
              </dl>
            </section>
            {s.plays > 0 && (
              <div className="grid items-start gap-8 lg:grid-cols-3">
                <Top title="Top Tracks">
                  {s.top_tracks.map(({ track, plays }) => (
                    <TrackLine key={track.id} track={track} detail={plural(plays, 'play')} />
                  ))}
                </Top>
                <Top title="Top Albums">
                  {s.top_albums.map((a) => (
                    <LinkLine
                      key={a.id}
                      to={`/albums/${a.id}`}
                      name={a.title}
                      under={a.album_artist}
                      plays={a.plays}
                    >
                      <Cover kind="album" id={a.id} size={96} className="size-10 shrink-0" />
                    </LinkLine>
                  ))}
                </Top>
                <Top title="Top Artists">
                  {s.top_artists.map((a) => (
                    <LinkLine key={a.id} to={`/artists/${a.id}`} name={a.name} plays={a.plays} />
                  ))}
                </Top>
              </div>
            )}
          </>
        )}
        {plays.length > 0 && (
          <section aria-labelledby="plays-recent">
            <h2 id="plays-recent" className="mb-2 text-lg font-bold">
              Recently Played
            </h2>
            <ol className="flex flex-col">
              {plays.map((p) => (
                <TrackLine key={p.id} track={p.track} detail={when(p.at)} />
              ))}
            </ol>
            {recent.hasNextPage && (
              <LoadMore next={recent.fetchNextPage} loading={recent.isFetchingNextPage} />
            )}
          </section>
        )}
      </div>
    </>
  )
}

/** "3 h 20 min": about, as a play is the track's whole length here. */
export function listening(seconds: number): string {
  const min = Math.round(seconds / 60)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60).toLocaleString()} h ${min % 60} min`
}

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) // prettier-ignore

function Total({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex flex-col-reverse rounded-lg border-2 border-outline bg-surface-raised p-4 max-md:p-3">
      <dt className="text-[13px] text-muted-foreground">{name}</dt>
      <dd className="text-2xl font-bold tabular-nums max-md:text-lg">{value}</dd>
    </div>
  )
}

function Top({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h2 className="mb-2 text-lg font-bold">{title}</h2>
      <ol className="flex flex-col">{children}</ol>
    </section>
  )
}

const LINE = 'flex min-w-0 flex-1 items-center gap-3 rounded-md p-1.5 text-left hover:bg-accent'

function Words({ name, under }: { name: string; under?: string | null }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate font-medium">{name}</span>
      {under && <span className="block truncate text-[13px] text-muted-foreground">{under}</span>}
    </span>
  )
}

const DETAIL = 'shrink-0 text-[12px] text-muted-foreground tabular-nums'

/** A played track: press to play it again. */
function TrackLine({ track: t, detail }: { track: Track; detail: string }) {
  const navigate = useNavigate()
  const name = t.title ?? t.file_name
  return (
    <li className="flex items-center gap-1">
      <button type="button" onClick={() => void player.playTracks([playable(t)])} className={LINE}>
        <span className="sr-only">Play </span>
        <TrackArt track={t} className="size-10" />
        <Words name={name} under={t.artist ?? 'Unknown artist'} />
        <span className={DETAIL}>{detail}</span>
      </button>
      <MoreMenu
        variant="ghost"
        label={`More for ${name}`}
        actions={() => trackActions([t.id], t, (path) => void navigate(path))}
      />
    </li>
  )
}

function LinkLine({
  to,
  name,
  under,
  plays,
  children,
}: {
  to: string
  name: string
  under?: string
  plays: number
  children?: ReactNode
}) {
  return (
    <li className="flex">
      <Link to={to} className={LINE}>
        {children}
        <Words name={name} under={under} />
        <span className={DETAIL}>{plural(plays, 'play')}</span>
      </Link>
    </li>
  )
}
