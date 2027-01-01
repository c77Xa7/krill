import { Pause, Play, Shuffle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { playable, player, usePlayer } from '@/features/player'
import { current } from '@/features/player/queue'

type Row = Parameters<typeof playable>[0]

const SIZE = 'max-lg:h-10 max-lg:px-4 @max-[14rem]/head:flex-1 @max-[14rem]/head:px-0'

/** Play and Shuffle for a list of tracks (album, playlist, artist). While one of them is the
 * current track, Play pauses and resumes it instead of starting the list again. */
export function PlayAll({ tracks, label }: { tracks: Row[]; label: string }) {
  const list = () => tracks.map(playable)
  const { queue, status } = usePlayer()
  const now = current(queue)?.track.id
  const mine = now !== undefined && tracks.some((t) => t.id === now)
  const playing = mine && (status === 'playing' || status === 'loading')
  return (
    // Always on one row: beside a picture on a phone (ItemHead) they share its width.
    <div className="flex items-center gap-2 @max-[14rem]/head:w-full">
      {/* Phones: the page's main action, at the default size (DESIGN.md 3). */}
      <Button
        size="sm"
        className={SIZE}
        disabled={!tracks.length}
        onClick={() => void (mine ? player.toggle() : player.playTracks(list()))}
        aria-label={`${playing ? 'Pause' : 'Play'} ${label}`}
      >
        {/* As wide as Pause even while it says Play, so that the row does not change with it. */}
        <span className="grid place-items-center *:flex *:items-center *:gap-1.5 *:[grid-area:1/1]">
          <span aria-hidden="true" className="invisible">
            <Pause /> Pause
          </span>
          <span>
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{' '}
            {playing ? 'Pause' : 'Play'}
          </span>
        </span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        className={SIZE}
        disabled={!tracks.length}
        aria-label={`Shuffle ${label}`}
        onClick={() => {
          player.setShuffle(true)
          const start = Math.floor(Math.random() * tracks.length)
          void player.playTracks(list(), start)
        }}
      >
        <Shuffle aria-hidden="true" /> Shuffle
      </Button>
    </div>
  )
}
