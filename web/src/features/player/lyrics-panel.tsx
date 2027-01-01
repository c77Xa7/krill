import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { call } from '@/features/auth/api'
import { player, usePlayer } from '@/features/player'
import { current } from '@/features/player/queue'
import { getClient } from '@/lib/connection'
import { cn } from '@/lib/utils'

export async function getLyrics(trackId: number) {
  return call(getClient().GET('/api/tracks/{track_id}/lyrics', { params: { path: { track_id: trackId } } }))
}

/** Index of the synced line playing at `ms`, or -1 before the first one. */
export function activeLine(lines: { time_ms: number }[], ms: number): number {
  let lo = 0
  let hi = lines.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].time_ms <= ms) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/** Lyrics of the current track: synced lines highlight and scroll with playback; click a line to seek. */
export function LyricsPanel({ large = false }: { large?: boolean }) {
  const s = usePlayer()
  const t = current(s.queue)?.track
  const lyrics = useQuery({
    queryKey: ['lyrics', t?.id],
    queryFn: () => getLyrics(t?.id ?? 0),
    enabled: !!t,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const synced = lyrics.data?.synced ?? null
  const active = synced ? activeLine(synced, s.position * 1000) : -1
  const activeRef = useRef<HTMLLIElement | null>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [active])

  const from = lyrics.data?.source === 'online' && (
    <p className="mt-4 text-[13px] text-muted-foreground">Lyrics from LRCLIB</p>
  )

  if (!t) return <p className="text-muted-foreground">Play something to see its lyrics.</p>
  if (lyrics.isPending) return <p className="text-muted-foreground">Loading…</p>
  if (lyrics.isError) return <p className="text-muted-foreground">{lyrics.error.message}</p>
  if (synced?.length) {
    return (
      <>
        <ol aria-label="Lyrics" className={cn('flex flex-col gap-1', large ? 'text-2xl' : 'text-[15px]')}>
          {synced.map((l, i) => (
            <li
              key={i}
              ref={i === active ? activeRef : undefined}
              aria-current={i === active ? 'true' : undefined}
            >
              <button
                type="button"
                onClick={() => player.seek(l.time_ms / 1000)}
                className={cn(
                  'w-full rounded-md px-1 text-left font-medium transition-colors',
                  i === active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {l.text || '♪'}
              </button>
            </li>
          ))}
        </ol>
        {from}
      </>
    )
  }
  if (lyrics.data?.plain) {
    return (
      <>
        <p className={cn('whitespace-pre-line', large ? 'text-xl' : 'text-[15px]')} aria-label="Lyrics">
          {lyrics.data.plain}
        </p>
        {from}
      </>
    )
  }
  return <p className="text-muted-foreground">No lyrics for this track.</p>
}
