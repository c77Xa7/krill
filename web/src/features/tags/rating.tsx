import { Heart, Star } from 'lucide-react'
import { useState, type CSSProperties } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** Half-star rating on MusicBee's 0–100 scale (10 per half star). Clicking the current value clears it.
 * A higher rating pops its new stars (index.css, Rating stars). */
export function RatingControl({
  value,
  onChange,
  disabled,
  large = false,
}: {
  value: number | null
  onChange: (value: number | null) => void
  disabled?: boolean
  /** Alone in a dialog: stars big enough for a finger on each half. */
  large?: boolean
}) {
  const stars = (value ?? 0) / 20
  const size = large ? 'size-12' : 'size-7'
  const [hover, setHover] = useState(0)
  // The rating just picked here and the one before: once it shows, the stars it filled pop.
  const [picked, setPicked] = useState<{ from: number; to: number; id: number } | null>(null)
  const pop = picked && picked.to === value ? picked : null
  function pick(v: number) {
    setHover(0)
    const next = v === value ? null : v
    setPicked(next && next > (value ?? 0) ? { from: value ?? 0, to: next, id: Date.now() } : null)
    onChange(next)
  }
  return (
    <div role="group" aria-label="Rating" className={cn('flex items-center gap-2', large && 'flex-col')}>
      <div className="flex" onPointerLeave={() => setHover(0)}>
        {[0, 1, 2, 3, 4].map((i) => {
          const part = (n: number) => `${Math.min(1, Math.max(0, n / 20 - i)) * 100}%` // 0, 50 or 100
          const first = pop ? Math.floor(pop.from / 20) : 0
          const popping = !!pop && i >= first && i < pop.to / 20
          const last = !!pop && i === Math.ceil(pop.to / 20) - 1
          const n = { '--n': i - first } as CSSProperties
          return (
            <span key={i} className={cn('relative', size)}>
              {/* A new key starts the pop again on a star that has popped before. */}
              <span
                key={popping ? pop.id : 'still'}
                className={cn('absolute inset-0', popping && 'rating-pop')}
                style={n}
              >
                <Star className={cn('absolute inset-0 text-muted-foreground/50', size)} aria-hidden="true" />
                <span className="absolute inset-0 overflow-hidden" style={{ width: part(hover) }}>
                  <Star className={cn('fill-primary/40 text-transparent', size)} aria-hidden="true" />
                </span>
                <span className="absolute inset-0 overflow-hidden" style={{ width: part(value ?? 0) }}>
                  <Star className={cn('fill-primary text-outline', size)} aria-hidden="true" />
                </span>
              </span>
              {last && (
                <span
                  key={`dots${pop.id}`}
                  className={cn('rating-burst', large ? 'text-[40px]' : 'text-[24px]')}
                  style={n}
                  aria-hidden="true"
                  onAnimationEnd={() => setPicked(null)}
                >
                  {[0, 1, 2, 3, 4, 5].map((k) => (
                    <i
                      key={k}
                      style={{ '--a': `${k * 60 + 30}deg`, '--d': k % 2 ? 0.75 : 1 } as CSSProperties}
                    />
                  ))}
                </span>
              )}
              {[10, 20].map((half) => {
                const v = i * 20 + half
                return (
                  <button
                    key={half}
                    type="button"
                    disabled={disabled}
                    onClick={() => pick(v)}
                    onPointerEnter={(e) => e.pointerType === 'mouse' && !disabled && setHover(v)}
                    aria-label={`${v / 20} ${v === 20 ? 'star' : 'stars'}${v === value ? ' (click to clear)' : ''}`}
                    aria-pressed={v === value}
                    className={cn(
                      'absolute top-0 h-full w-1/2 rounded-sm disabled:cursor-not-allowed',
                      half === 10 ? 'left-0' : 'right-0',
                    )}
                  />
                )
              })}
            </span>
          )
        })}
      </div>
      <span className="text-[13px] text-muted-foreground tabular-nums">
        {value ? `${stars} of 5` : 'Not rated'}
      </span>
    </div>
  )
}

export function LovedToggle({
  loved,
  onChange,
  disabled,
}: {
  loved: boolean
  onChange: (loved: boolean) => void
  disabled?: boolean
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled}
      aria-pressed={loved}
      onClick={() => onChange(!loved)}
      className="rounded-full"
    >
      <Heart className={cn(loved && 'fill-destructive text-destructive')} aria-hidden="true" />
      {loved ? 'Loved' : 'Love'}
    </Button>
  )
}
