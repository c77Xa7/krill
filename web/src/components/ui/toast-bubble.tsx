import { Check } from 'lucide-react'
import { useLayoutEffect } from 'react'

import { Waiting, bubble } from '@/lib/toast'
import { cn } from '@/lib/utils'

const R = 21
const ROUND = 2 * Math.PI * R

/** "7", "950", "1.2k": it has to fit the circle. */
const short = (n: number) => (n < 1000 ? String(n) : `${Math.floor(n / 100) / 10}k`)

/** A running job as a circle: how many items are left, with its progress around it, and a tick on
 * plain green once it is done. A tap opens its toast. Top left on phones (the logo makes room,
 * index.css) and the size of the page's round buttons there; where the job toasts are on wide
 * screens. */
export function ToastBubble() {
  const b = bubble.use()
  const on = b !== null
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-bubble', on)
  }, [on])
  if (!b) return null
  const left = b.progress && b.progress.total - b.progress.done
  const part = b.progress ? b.progress.done / b.progress.total : 0.25
  return (
    <button
      type="button"
      data-toast-bubble=""
      onClick={b.open}
      className={cn(
        'pointer-events-auto fixed top-[calc(var(--safe-top)+var(--http-h,0px)+0.5rem)] left-3 z-70 flex size-10 animate-in items-center justify-center rounded-full font-mono font-bold shadow-hard duration-150 zoom-in-50 fade-in-0 lg:top-auto lg:right-6 lg:bottom-26 lg:left-auto lg:size-12',
        b.done ? 'bg-ok text-ok-foreground' : 'bg-foreground text-surface',
        left !== null && left > 99 ? 'text-[11px]' : 'text-[14px]',
      )}
    >
      {!b.done && (
        <svg viewBox="0 0 48 48" className="absolute inset-0 -rotate-90" aria-hidden="true">
          <circle cx="24" cy="24" r={R} fill="none" strokeWidth="4" className="stroke-current opacity-25" />
          <circle
            cx="24"
            cy="24"
            r={R}
            fill="none"
            strokeWidth="4"
            strokeDasharray={ROUND}
            strokeDashoffset={ROUND * (1 - part)}
            style={{ transformOrigin: 'center' }}
            className={cn(
              'transition-[stroke-dashoffset] duration-300',
              'stroke-primary',
              !b.progress && 'animate-spin',
            )}
          />
        </svg>
      )}
      <span className="sr-only">
        {b.message}
        {b.done ? ', done' : ', running'}. Show details
      </span>
      {b.done ? (
        <Check className="size-6 animate-check-pop" strokeWidth={3} aria-hidden="true" />
      ) : (
        <span aria-hidden="true">{left === null ? '…' : short(left)}</span>
      )}
      {left !== null && !b.done && <span className="sr-only">{left} left</span>}
      <Waiting lane="bubbles" />
    </button>
  )
}
