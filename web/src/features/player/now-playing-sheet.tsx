import { ChevronDown, ListMusic, MicVocal, SlidersVertical, type LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { Cover } from '@/features/library/cover'
import { usePlayer } from '@/features/player'
import { CastButton } from '@/features/player/cast-button'
import { EqualizerPanel } from '@/features/player/equalizer'
import { LyricsPanel } from '@/features/player/lyrics-panel'
import { MiniPlayer } from '@/features/player/mini-player'
import { startMorph } from '@/features/player/now-playing-morph'
import { Controls, SeekBar, SourceBadge } from '@/features/player/player-bar'
import { current } from '@/features/player/queue'
import { QueuePanel } from '@/features/player/queue-panel'
import { SleepButton } from '@/features/player/sleep-button'
import { MoreMenu, trackActions } from '@/features/shell/item-actions'
import { cn } from '@/lib/utils'

// The bottom row: plain icons, only the play button is filled.
const ICON = 'size-11 rounded-full text-muted-foreground [&_svg]:size-5!'

/** Phones: now playing over the whole screen, which grows out of the mini player and shrinks back
 * into it (now-playing-morph.ts). It stays until it has shrunk after `open` goes false. */
export function NowPlayingSheet({ open, onClosed }: { open: boolean; onClosed: () => void }) {
  const ref = useRef<HTMLElement>(null)
  const morph = useRef<ReturnType<typeof startMorph>>(null)
  const navigate = useNavigate()
  const leave = useRef(() => {})
  useLayoutEffect(() => {
    // Back to where the mini player opened it.
    leave.current = () => {
      if ((window.history.state as { idx?: number } | null)?.idx) void navigate(-1)
      else void navigate('/albums')
    }
  })
  useLayoutEffect(() => {
    if (!ref.current) return
    const m = startMorph(ref.current, () => leave.current())
    morph.current = m
    return () => m.stop()
  }, [])
  useEffect(() => {
    if (!open) morph.current?.settle(1, onClosed)
    else if (!morph.current?.held()) morph.current?.settle(0)
  }, [open, onClosed])
  // The page behind stays where it is.
  useEffect(() => {
    const root = document.documentElement.style
    root.overflow = 'hidden'
    return () => void (root.overflow = '')
  }, [])

  const s = usePlayer()
  const t = current(s.queue)?.track
  return (
    <main
      ref={ref}
      // Its outline is past the screen's edges until it shrinks.
      className="fixed -inset-x-0.5 top-[calc(var(--safe-top)+var(--http-h,0px)-2px)] -bottom-0.5 z-35 border-2 border-outline bg-surface transition-none lg:hidden"
    >
      {/* What it turns into: the mini player itself, over the real one when it gets there. */}
      <div
        data-np-mini=""
        inert
        aria-hidden="true"
        // Without its lower edge, which would cross the panel until that is as small, and without
        // its thumbnail, as the artwork is on its way there.
        className="pointer-events-none invisible absolute top-0 left-0 [&_a>:first-child]:invisible [&>section]:border-b-transparent"
      >
        <MiniPlayer />
      </div>
      <div className="absolute inset-0 overflow-hidden rounded-[inherit]">
        <div data-np-scroller="" className="absolute inset-0 overflow-y-auto overscroll-contain">
          <section
            aria-label="Track"
            className="flex h-full min-h-128 flex-col px-6 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            <h1 className="sr-only">Now Playing</h1>
            <div
              data-np-fade=""
              data-round=""
              data-bubble-room=""
              className="-mx-3 flex h-12 items-center gap-2"
            >
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close now playing"
                onClick={() => morph.current?.settle(1, () => leave.current())}
                className="[&_svg]:size-6!"
              >
                <ChevronDown aria-hidden="true" />
              </Button>
              <div className="min-w-0 flex-1 text-center leading-tight">
                {t?.album && (
                  <>
                    <p className="text-[12px] text-muted-foreground">From the album</p>
                    <p className="truncate text-[14px] font-semibold">
                      {t.album_id ? <Link to={`/albums/${t.album_id}`}>{t.album}</Link> : t.album}
                    </p>
                  </>
                )}
              </div>
              {t ? (
                <MoreMenu
                  variant="ghost"
                  label="More track actions"
                  actions={() => trackActions([t.id], t, (path) => void navigate(path))}
                />
              ) : (
                <span className="size-10" />
              )}
            </div>
            {/* The artwork takes the room the rest leaves. */}
            <div className="@container-size flex min-h-0 flex-1 items-center justify-center">
              <div className="relative aspect-square w-[min(100cqw,calc(100cqh-2.5rem))]">
                <div data-np-cover="" className="absolute inset-0 aspect-square rounded-sm shadow-hard-lg">
                  <Cover
                    kind={t?.album_id ? 'album' : 'track'}
                    id={t ? (t.album_id ?? t.id) : null}
                    size={512}
                  />
                </div>
              </div>
            </div>
            <div data-np-fade="" className="flex flex-col">
              <p className="truncate font-heading text-2xl font-bold">
                {t ? (t.title ?? t.file_name) : 'Nothing playing'}
              </p>
              <p className="truncate text-base text-muted-foreground">
                {t ? (t.artist ?? 'Unknown artist') : 'Choose something to play'}
              </p>
              <SeekBar large slim className="mt-2 mb-3" />
              <Controls size="xl" />
              <div data-round="" className="-mx-2 mt-4 flex items-center justify-between gap-1">
                <CastButton className={ICON} />
                <SleepButton className={ICON} />
                <Panel
                  title="Equalizer"
                  Icon={SlidersVertical}
                  className={cn(s.equalizer.enabled && 'text-primary')}
                >
                  <EqualizerPanel />
                </Panel>
                <SourceBadge short />
                <Panel title="Lyrics" Icon={MicVocal}>
                  <LyricsPanel large />
                </Panel>
                <Panel title="Queue" heading="Up Next" Icon={ListMusic}>
                  <QueuePanel />
                </Panel>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}

/** An icon that opens its panel as a bottom sheet. */
function Panel({
  title,
  heading = title,
  Icon,
  className,
  children,
}: {
  title: string
  heading?: string
  Icon: LucideIcon
  className?: string
  children: ReactNode
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={title} className={cn(ICON, className)}>
          <Icon aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent title={heading}>{children}</SheetContent>
    </Sheet>
  )
}
