import { Loader2, Play, RotateCw, Shuffle, Square } from 'lucide-react'
import { type ReactNode } from 'react'
import { Link } from 'react-router'

import { CastButton } from '@/features/player/cast-button'
import { SleepButton } from '@/features/player/sleep-button'
import { playRadio, shuffleRadio, stop, useRadio } from '@/features/radio/radio-player'
import { StationArt } from '@/features/radio/station-dialog'
import { cn } from '@/lib/utils'

/** The player bar's contents while a station plays: no seeking, only stop and
 * shuffle (another station at random). */
export function RadioBar({ compact = false, extra }: { compact?: boolean; extra?: ReactNode }) {
  const r = useRadio()
  if (!r.station) return null
  const s = r.station
  const line =
    r.status === 'error'
      ? r.error
      : r.status === 'loading'
        ? 'Connecting…'
        : r.status === 'paused'
          ? 'Paused'
          : (r.title ?? s.name)
  return (
    <>
      <Link
        to="/radio"
        className="flex min-w-0 flex-1 items-center gap-3 rounded-md sm:flex-none sm:basis-72"
      >
        <StationArt
          url={s.image_url}
          storedFor={s.custom_image ? s.id : null}
          className={compact ? 'size-10' : 'size-12'}
        />
        <span className="min-w-0">
          <span className="sr-only">Radio: </span>
          <span className="flex items-center gap-2">
            <span className="truncate font-semibold">{s.name}</span>
            {r.status === 'playing' && (
              <span className="rounded-full border-2 border-outline bg-primary px-1.5 text-[10px] leading-4 font-bold text-primary-foreground">
                LIVE
              </span>
            )}
          </span>
          <span
            role="status"
            className={cn(
              'block truncate text-[13px]',
              r.status === 'error' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {line}
          </span>
        </span>
      </Link>
      <div data-round="" className={cn('flex items-center gap-2', !compact && 'flex-[2] justify-center')}>
        <CastButton />
        <SleepButton radio />
        {r.status === 'error' && (
          <button
            type="button"
            aria-label="Try again"
            onClick={() => void playRadio(s)}
            className="flex size-10 items-center justify-center rounded-full hover:bg-accent"
          >
            <RotateCw className="size-4" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          aria-label="Shuffle stations"
          title="Shuffle stations"
          onClick={() => void shuffleRadio()}
          className="flex size-10 items-center justify-center rounded-full hover:bg-accent"
        >
          <Shuffle className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={r.status === 'paused' ? 'Play radio' : 'Stop radio'}
          onClick={() => (r.status === 'paused' ? void playRadio(s) : stop())}
          className={cn(
            'flex shrink-0 items-center justify-center rounded-full border-2 border-outline bg-primary text-primary-foreground press',
            compact ? 'size-11' : 'size-12',
          )}
        >
          {r.status === 'loading' ? (
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
          ) : r.status === 'paused' ? (
            <Play className="size-5" aria-hidden="true" />
          ) : (
            <Square className="size-4 fill-current" aria-hidden="true" />
          )}
        </button>
      </div>
      {extra}
    </>
  )
}
