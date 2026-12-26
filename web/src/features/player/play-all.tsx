import { Pause, Play, Shuffle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { playable, player, usePlayer } from '@/features/player'
import { current } from '@/features/player/queue'

type Row = Parameters<typeof playable>[0]

/** Play and Shuffle for a list of tracks (album, playlist, artist). While one of them is the
 * current track, Play pauses and resumes it instead of starting the list again. */
export function PlayAll({ tracks, label }: { tracks: Row[]; label: string }) {
  const list = () => tracks.map(playable)
  const { queue, status } = usePlayer()
  const now = current(queue)?.track.id
  const mine = now !== undefined && tracks.some((t) => t.id === now)
  const playing = mine && (status === 'playing' || status === 'loading')
  return (
    <>
      {/* Phones: the page's main action, at the default size (DESIGN.md 3). */}
      <Button
        size="sm"
        className="max-lg:h-10 max-lg:px-4"
        disabled={!tracks.length}
        onClick={() => void (mine ? player.toggle() : player.playTracks(list()))}
        aria-label={`${playing ? 'Pause' : 'Play'} ${label}`}
      >
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />} {playing ? 'Pause' : 'Play'}
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="max-lg:h-10 max-lg:px-4"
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
    </>
  )
}
