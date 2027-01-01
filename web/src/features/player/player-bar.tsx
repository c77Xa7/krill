import {
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersVertical,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { toast } from '@/lib/toast'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Cover } from '@/features/library/cover'
import { formatDuration } from '@/features/library/format'
import { player, usePlayer } from '@/features/player'
import { CastButton } from '@/features/player/cast-button'
import { current, type Repeat as RepeatMode } from '@/features/player/queue'
import { shortSource } from '@/features/player/rules'
import { SleepButton } from '@/features/player/sleep-button'
import { RadioBar } from '@/features/radio/radio-bar'
import { useRadio } from '@/features/radio/radio-player'
import { usePlayerAccent } from '@/features/settings/player-accent'
import { setEqualizerOpen, useEqualizerOpen } from '@/features/shell/context-panel'
import { useLocal } from '@/lib/connection'
import { cn } from '@/lib/utils'

const fmt = (s: number | null | undefined) => (s ? formatDuration(s) : '0:00')

/** Seek bar: drag shows the new time; the jump happens on release. `large` is the phone's thick
 * bar (DESIGN.md 3): a bigger thumb and the new time above it while dragging. `slim` with it: a thin
 * bar across the full width, the times under it. */
export function SeekBar({
  className,
  large = false,
  slim = false,
}: {
  className?: string
  large?: boolean
  slim?: boolean
}) {
  const s = usePlayer()
  const [drag, setDrag] = useState<number | null>(null)
  const duration = s.duration ?? 0
  const value = drag ?? Math.min(s.position, duration)
  const pct = duration ? (value / duration) * 100 : 0
  const fill = {
    '--fill': `${pct}%`,
    ...(slim && { '--surface-raised': 'color-mix(in oklab, var(--fg) 22%, transparent)' }),
  } as React.CSSProperties
  return (
    <div
      className={cn(
        'flex items-center gap-2 font-mono text-[12px] tabular-nums',
        slim && 'flex-wrap gap-0',
        className,
      )}
    >
      <span className={cn('w-10 text-muted-foreground', slim ? 'order-1 -mt-2' : 'text-right')}>
        {fmt(value)}
      </span>
      <span className={cn('relative flex flex-1 items-center', slim && 'basis-full')}>
        {large && drag !== null && (
          <span
            className="pointer-events-none absolute -top-9 -translate-x-1/2 rounded-md border-2 border-outline bg-surface-raised px-2 py-0.5 text-[13px] font-semibold"
            style={{ left: `${pct}%` }}
            aria-hidden="true"
          >
            {fmt(drag)}
          </span>
        )}
        {large && (
          // The phone's track is drawn here so the input itself can be a 44px-tall touch target.
          <span
            aria-hidden="true"
            className={cn(
              'krill-range pointer-events-none absolute inset-x-0 h-4',
              slim && 'h-1.5 border-0!',
            )}
            style={fill}
          />
        )}
        <input
          type="range"
          aria-label="Seek"
          aria-valuetext={`${fmt(value)} of ${fmt(duration)}`}
          min={0}
          max={duration || 1}
          step={0.5}
          value={value}
          disabled={!duration}
          onChange={(e) => setDrag(Number(e.target.value))}
          onPointerUp={() => {
            if (drag !== null) player.seek(drag)
            setDrag(null)
          }}
          onKeyUp={() => {
            if (drag !== null) player.seek(drag)
            setDrag(null)
          }}
          // A touch the page took for scrolling: no seek, and the bar follows the music again.
          onPointerCancel={() => setDrag(null)}
          onBlur={() => setDrag(null)}
          className={cn(
            'krill-range flex-1',
            large ? 'relative h-11 border-transparent! bg-none!' : 'h-2',
            large && !slim && 'krill-range-lg',
          )}
          style={fill}
        />
      </span>
      <span className={cn('w-10 text-muted-foreground', slim && 'order-1 -mt-2 ml-auto text-right')}>
        {fmt(duration)}
      </span>
    </div>
  )
}

const PLAY_SIZE = { sm: 'size-11', md: 'size-12', lg: 'size-16' }

export function PlayButton({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const s = usePlayer()
  const playing = s.status === 'playing'
  const Icon = s.status === 'loading' ? Loader2 : playing ? Pause : Play
  return (
    <button
      type="button"
      aria-label={playing ? 'Pause' : 'Play'}
      disabled={!current(s.queue)}
      onClick={() => void player.toggle()}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full border-2 border-outline bg-primary text-primary-foreground press disabled:opacity-50',
        PLAY_SIZE[size],
      )}
    >
      <Icon className={cn(size === 'lg' ? 'size-7' : 'size-5', s.status === 'loading' && 'animate-spin')} />
    </button>
  )
}

const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' }
const REPEAT_LABEL: Record<RepeatMode, string> = { off: 'Repeat off', all: 'Repeat all', one: 'Repeat one' }

/** `xl`: the phone's now playing, spread over its width. */
export function Controls({ size = 'md' }: { size?: 'md' | 'lg' | 'xl' }) {
  const s = usePlayer()
  const q = s.queue
  const RepeatIcon = q.repeat === 'one' ? Repeat1 : Repeat
  const icon = size === 'md' ? 'size-4' : 'size-5'
  const skip = size === 'xl' ? 'size-7' : icon
  return (
    <div
      data-round=""
      className={cn('flex items-center gap-2', size === 'xl' ? '-mx-2 justify-between' : 'justify-center')}
    >
      <Button
        variant="ghost"
        size="icon"
        aria-label="Shuffle"
        aria-pressed={q.shuffle}
        onClick={() => player.setShuffle(!q.shuffle)}
        className={cn('rounded-full', q.shuffle && 'text-primary')}
      >
        <Shuffle className={icon} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Previous"
        disabled={q.index < 0}
        onClick={() => void player.previous()}
        className="rounded-full"
      >
        <SkipBack className={skip} aria-hidden="true" />
      </Button>
      <PlayButton size={size === 'xl' ? 'lg' : size} />
      <Button
        variant="ghost"
        size="icon"
        aria-label="Next"
        disabled={q.index < 0 || (q.index >= q.items.length - 1 && q.repeat === 'off')}
        onClick={() => void player.next()}
        className="rounded-full"
      >
        <SkipForward className={skip} aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={REPEAT_LABEL[q.repeat]}
        aria-pressed={q.repeat !== 'off'}
        title={REPEAT_LABEL[q.repeat]}
        onClick={() => player.setRepeat(REPEAT_NEXT[q.repeat])}
        className={cn('rounded-full', q.repeat !== 'off' && 'text-primary')}
      >
        <RepeatIcon className={icon} aria-hidden="true" />
      </Button>
    </div>
  )
}

function VolumeControl() {
  const s = usePlayer()
  const Icon = s.muted || s.volume === 0 ? VolumeX : s.volume < 0.5 ? Volume1 : Volume2
  return (
    <div className="hidden items-center gap-1 lg:flex">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={s.muted ? 'Unmute' : 'Mute'}
        aria-pressed={s.muted}
        onClick={() => player.setMuted(!s.muted)}
        className="rounded-full"
      >
        <Icon aria-hidden="true" />
      </Button>
      <input
        type="range"
        aria-label="Volume"
        min={0}
        max={1}
        step={0.01}
        value={s.muted ? 0 : s.volume}
        onChange={(e) => player.setVolume(Number(e.target.value))}
        className="krill-range h-2 w-24"
        style={{ '--fill': `${(s.muted ? 0 : s.volume) * 100}%` } as React.CSSProperties}
      />
    </div>
  )
}

/** What is playing: "Original · FLAC 16/44.1", "Transcoded · FLAC → Opus 160 kbps". `short`, for a
 * phone's row of icons: "FLAC 16/44.1", "Transcoded · Opus". */
export function SourceBadge({ short = false }: { short?: boolean }) {
  const s = usePlayer()
  if (!s.source) return null
  const { label, transcoded } = s.source
  return (
    <Badge
      variant="outline"
      className={cn(
        'font-mono',
        transcoded && 'border-primary',
        short && 'block min-w-0 shrink truncate leading-5',
      )}
      title={transcoded ? 'Transcoded on the server' : 'The original file'}
    >
      {short ? shortSource(label) : label}
    </Badge>
  )
}

/** Opens the equalizer over the context panel, which is only on screen from the xl breakpoint;
 * below it the equalizer is a sheet on the now playing page. */
function EqualizerButton() {
  const open = useEqualizerOpen()
  const { equalizer } = usePlayer()
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Equalizer"
      aria-pressed={open}
      title={equalizer.enabled ? 'Equalizer (on)' : 'Equalizer (off)'}
      onClick={() => setEqualizerOpen(!open)}
      className={cn('hidden rounded-full xl:inline-flex', equalizer.enabled && 'text-primary')}
    >
      <SlidersVertical aria-hidden="true" />
    </Button>
  )
}

/** The player bar along the bottom of the app (DESIGN.md 2). */
export function PlayerBar() {
  const s = usePlayer()
  const item = current(s.queue)
  const t = item?.track
  const radio = useRadio()
  const local = useLocal()
  const bar = cn(
    'panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3',
    usePlayerAccent() && 'player-accent',
  )
  useEffect(() => {
    if (s.error) toast.error(s.error)
  }, [s.error])
  if (radio.station)
    return (
      <footer aria-label="Player" className={bar}>
        <RadioBar
          extra={
            <div data-round="" className="hidden items-center gap-3 md:flex">
              <VolumeControl />
            </div>
          }
        />
      </footer>
    )
  if (local) return null // only radio plays without a server
  return (
    <footer aria-label="Player" className={bar}>
      <Link to="/now-playing" aria-label="Now playing" className="shrink-0 rounded-sm">
        <Cover
          kind={t?.album_id ? 'album' : 'track'}
          id={t ? (t.album_id ?? t.id) : null}
          size={96}
          className="size-12"
        />
      </Link>
      <div className="min-w-0 flex-1 sm:flex-none sm:basis-56">
        <p className="truncate font-semibold">{t ? (t.title ?? t.file_name) : 'Nothing playing'}</p>
        <p className="truncate text-[13px] text-muted-foreground">
          {t ? (t.artist ?? 'Unknown artist') : 'Choose something to play'}
        </p>
      </div>
      <div className="flex min-w-0 flex-[2] flex-col gap-1">
        <Controls />
        <SeekBar className="hidden sm:flex" />
      </div>
      <div data-round="" className="hidden items-center gap-3 md:flex">
        <SourceBadge />
        <CastButton />
        <SleepButton />
        <EqualizerButton />
        <VolumeControl />
      </div>
    </footer>
  )
}
