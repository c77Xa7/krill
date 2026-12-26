import { Disc3 } from 'lucide-react'
import { useState } from 'react'

import { cn } from '@/lib/utils'

/** A cover from another site (New Releases, mixes, the SoundCloud feed), square and outlined
 * like an album's, with a disc when there is none or it fails to load. */
export function RemoteCover({ url, className }: { url?: string | null; className?: string }) {
  const [broken, setBroken] = useState(false)
  return (
    <div
      className={cn(
        'relative aspect-square overflow-hidden rounded-sm border-2 border-outline bg-surface-raised',
        className,
      )}
    >
      {url && !broken ? (
        <img
          src={url}
          alt=""
          className="size-full object-cover"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : (
        <Disc3 className="absolute inset-0 m-auto size-1/3 text-muted-foreground/50" aria-hidden="true" />
      )}
    </div>
  )
}
