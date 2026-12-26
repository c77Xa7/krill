import { Cast } from 'lucide-react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { castEnabled, toggleCast, useCast } from '@/features/player/cast'
import { isAppShell } from '@/lib/platform'
import { cn } from '@/lib/utils'

/** Casts the player or the radio to a Chromecast (decision 141). Shown while casting is on in
 * Settings (or a cast is running); where it cannot cast it says why instead. */
export function CastButton({ className }: { className?: string }) {
  const c = useCast()
  const enabled = castEnabled.use()
  const connected = c.state === 'connected'
  if (!enabled && !connected) return null
  const why =
    c.reason ??
    // In the apps the device picker itself does the thorough search, so it always opens.
    (c.state === 'no-devices' && !isAppShell()
      ? 'No Chromecast found on this network.'
      : c.state === 'unavailable'
        ? 'Casting isn’t ready yet. Try again in a moment.'
        : null)
  const label = why
    ? 'Cast (no device available)'
    : connected
      ? `Casting to ${c.device ?? 'a Chromecast'}`
      : c.state === 'connecting'
        ? 'Connecting to the Chromecast…'
        : 'Cast to a device'
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={connected}
      title={label}
      onClick={() => (why ? toast.info(why) : toggleCast())}
      className={cn(
        'rounded-full',
        why && 'text-muted-foreground',
        className,
        connected && 'text-primary',
        c.state === 'connecting' && 'animate-pulse',
      )}
    >
      <Cast aria-hidden="true" />
    </Button>
  )
}
