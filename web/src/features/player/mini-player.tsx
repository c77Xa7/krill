import { SkipForward } from 'lucide-react'
import { useRef, type TouchEvent } from 'react'
import { Link, useNavigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Cover } from '@/features/library/cover'
import { player, usePlayer } from '@/features/player'
import { CastButton } from '@/features/player/cast-button'
import { pullUp } from '@/features/player/now-playing-morph'
import { PlayButton } from '@/features/player/player-bar'
import { current } from '@/features/player/queue'
import { RadioBar } from '@/features/radio/radio-bar'
import { useRadio } from '@/features/radio/radio-player'
import { usePlayerAccent } from '@/features/settings/player-accent'
import { motionOff } from '@/lib/motion'
import { cn } from '@/lib/utils'

/** The phone's player, at the top of the bottom block above the tabs while something plays
 * (DESIGN.md 3). Tapped or pulled up, it grows into now playing; `hidden` keeps its place meanwhile. */
export function MiniPlayer({ hidden = false }: { hidden?: boolean }) {
  const s = usePlayer()
  const q = s.queue
  const t = current(q)?.track
  const pct = s.duration ? Math.min(100, (s.position / s.duration) * 100) : 0
  const radio = useRadio()
  const navigate = useNavigate()
  const from = useRef<{ x: number; y: number; at: number } | null>(null)
  const bar = useRef<HTMLElement>(null)
  const aside = useRef(0) // px the paused bar has been pulled sideways
  const slide = (x: number, ms: number) => {
    const el = bar.current
    if (!el) return
    el.style.transition = ms ? `translate ${ms}ms ease-out, opacity ${ms}ms ease-out` : ''
    el.style.translate = x ? `${x}px` : ''
    el.style.opacity = x ? String(Math.max(0, 1 - Math.abs(x) / el.offsetWidth)) : ''
  }
  const drop = () => {
    if (aside.current) slide(0, 200)
    aside.current = 0
    from.current = pullUp.y = null
  }
  // Pulled up: now playing opens at once and follows the finger from here (now-playing-morph.ts).
  // Paused, it can be swiped away to either side, which clears the queue.
  const pull = {
    onTouchStart: (e: TouchEvent) => {
      const { clientX: x, clientY: y } = e.touches[0]
      from.current = e.touches.length === 1 ? { x, y, at: e.timeStamp } : null
    },
    onTouchMove: (e: TouchEvent) => {
      const { clientX: x, clientY: y } = e.touches[0]
      if (from.current === null) return
      const dx = x - from.current.x
      const still = s.status === 'paused' || s.status === 'stopped'
      if (aside.current || (still && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(y - from.current.y))) {
        aside.current = dx || 1
        return slide(dx, 0)
      }
      if (from.current.y - y < 8) return
      from.current = null
      pullUp.y = y
      void navigate('/now-playing')
    },
    onTouchEnd: (e: TouchEvent) => {
      const width = bar.current?.offsetWidth ?? 0
      const x = aside.current
      const quick = !!from.current && Math.abs(x) / Math.max(1, e.timeStamp - from.current.at) > 0.5
      if (!(Math.abs(x) > width * 0.4 || (quick && Math.abs(x) > 40))) return drop()
      from.current = null
      aside.current = 0
      slide(Math.sign(x) * width, motionOff() ? 0 : 160)
      setTimeout(
        () => {
          player.clear()
          slide(0, 0) // the next thing played starts in its place
        },
        motionOff() ? 0 : 160,
      )
    },
    onTouchCancel: drop,
  }
  const look = cn(
    // As tall as the tabs under it (h-17): room under the play button's shadow.
    'relative flex h-17 items-center gap-2 border-b-2 border-outline px-1.5',
    // The panel's corners: it does not clip, as the dot rises over its edge.
    'rounded-t-[calc(var(--radius-xl)-2px)]',
    usePlayerAccent() && 'player-accent',
    hidden && 'invisible',
  )
  if (radio.station)
    return (
      <section data-mini-player="" data-round="" aria-label="Player" className={look}>
        <RadioBar compact />
      </section>
    )
  return (
    <section
      ref={bar}
      data-mini-player=""
      data-round=""
      aria-label="Player"
      className={cn(look, 'touch-none')}
      {...pull}
    >
      <span
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        aria-hidden="true"
      >
        <span className="absolute inset-x-0 top-0 h-1 bg-primary" style={{ width: `${pct}%` }} />
      </span>
      {/* Where it is now, plainer than the line's end alone: half on the bar and half above it,
          and clear of the rounded corners. */}
      <span
        className="pointer-events-none absolute -top-[7px] size-3 -translate-x-1/2 rounded-full border-2 border-outline bg-primary"
        style={{ left: `clamp(10px, ${pct}%, calc(100% - 10px))` }}
        aria-hidden="true"
      />
      <Link to="/now-playing" className="flex min-w-0 flex-1 items-center gap-3 rounded-md">
        <Cover
          kind={t?.album_id ? 'album' : 'track'}
          id={t ? (t.album_id ?? t.id) : null}
          size={96}
          className="size-10 shrink-0"
        />
        <span className="min-w-0">
          <span className="sr-only">Now playing: </span>
          <span className="block truncate font-semibold">
            {t ? (t.title ?? t.file_name) : 'Nothing playing'}
          </span>
          <span className="block truncate text-[13px] text-muted-foreground">
            {t ? (t.artist ?? 'Unknown artist') : 'Choose something to play'}
          </span>
        </span>
      </Link>
      <CastButton className="size-10" />
      <PlayButton size="sm" />
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next"
        disabled={q.index < 0 || (q.index >= q.items.length - 1 && q.repeat === 'off')}
        onClick={() => void player.next()}
        className="rounded-full"
      >
        <SkipForward className="size-5" aria-hidden="true" />
      </Button>
    </section>
  )
}
