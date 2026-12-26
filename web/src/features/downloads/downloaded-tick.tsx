import { Check } from 'lucide-react'

import { cn } from '@/lib/utils'

/** The accent tick on a cover: every track of the album is on this phone and plays offline. */
export function DownloadedTick({ className }: { className?: string }) {
  return (
    <span
      title="Downloaded"
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-outline bg-primary text-primary-foreground',
        className,
      )}
    >
      <Check className="size-3.5" strokeWidth={3} aria-hidden="true" />
      <span className="sr-only">Downloaded</span>
    </span>
  )
}
