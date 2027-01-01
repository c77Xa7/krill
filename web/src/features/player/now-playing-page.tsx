import { SlidersVertical } from 'lucide-react'
import { Link, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { Cover } from '@/features/library/cover'
import { usePlayer } from '@/features/player'
import { EqualizerPanel } from '@/features/player/equalizer'
import { LyricsPanel } from '@/features/player/lyrics-panel'
import { CastButton } from '@/features/player/cast-button'
import { Controls, SeekBar, SourceBadge } from '@/features/player/player-bar'
import { QueuePanel } from '@/features/player/queue-panel'
import { SleepButton } from '@/features/player/sleep-button'
import { current } from '@/features/player/queue'
import { MoreMenu, trackActions } from '@/features/shell/item-actions'
import { PageHeader } from '@/features/browse/parts'

/** Full-screen now playing on wide screens (DESIGN.md 2): big art, thick seek bar, lyrics and the
 * queue. Phones have NowPlayingSheet. */
export function NowPlayingPage() {
  const navigate = useNavigate()
  const go = (path: string) => void navigate(path)
  const s = usePlayer()
  const t = current(s.queue)?.track
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title="Now Playing" />
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-8 p-6">
        <section aria-label="Track" className="flex flex-col items-center gap-5">
          <Cover
            kind={t?.album_id ? 'album' : 'track'}
            id={t ? (t.album_id ?? t.id) : null}
            size={512}
            className="w-full max-w-[420px] shadow-hard-lg"
          />
          <div className="w-full max-w-[420px] text-center">
            <p className="truncate font-heading text-2xl font-bold">
              {t ? (t.title ?? t.file_name) : 'Nothing playing'}
            </p>
            <p className="truncate text-muted-foreground">
              {t?.artist ?? (t ? 'Unknown artist' : 'Choose something to play')}
              {t?.album && (
                <>
                  {' · '}
                  {t.album_id ? (
                    <Link to={`/albums/${t.album_id}`} className="hover:underline">
                      {t.album}
                    </Link>
                  ) : (
                    t.album
                  )}
                </>
              )}
            </p>
          </div>
          <SeekBar large className="w-full max-w-[520px]" />
          <Controls size="lg" />
          <div className="flex flex-wrap items-center justify-center gap-3">
            <CastButton />
            <SleepButton />
            <SourceBadge />
            {t && (
              <MoreMenu
                variant="ghost"
                label="More track actions"
                actions={() => trackActions([t.id], t, go)}
              />
            )}
            {/* From xl the player bar opens it over the context panel instead. */}
            <EqualizerSheet className="xl:hidden" />
          </div>
        </section>
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="np-lyrics" className="flex max-h-[50vh] flex-col gap-2">
            <h2 id="np-lyrics" className="text-lg font-bold">
              Lyrics
            </h2>
            <div className="min-h-0 overflow-y-auto">
              <LyricsPanel large />
            </div>
          </section>
          <section aria-labelledby="np-queue" className="flex flex-col gap-2">
            <h2 id="np-queue" className="text-lg font-bold">
              Up next
            </h2>
            <QueuePanel />
          </section>
        </div>
      </div>
    </div>
  )
}

function EqualizerSheet({ className }: { className: string }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm" className={className}>
          <SlidersVertical aria-hidden="true" /> Equalizer
        </Button>
      </SheetTrigger>
      <SheetContent title="Equalizer">
        <EqualizerPanel />
      </SheetContent>
    </Sheet>
  )
}
