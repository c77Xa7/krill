import { Moon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { usePlayer } from '@/features/player'
import { setSleep, sleepAt } from '@/features/player/sleep'
import { cn } from '@/lib/utils'

const MINUTES = [15, 30, 45, 60, 90]

/** The sleep timer: pauses the music, or stops the station, after a while. `radio`: a station has no
 * end to wait for. */
export function SleepButton({ radio = false, className }: { radio?: boolean; className?: string }) {
  const at = sleepAt.use()
  const { stopAfter } = usePlayer()
  const on = at !== null || (stopAfter && !radio)
  const when =
    at !== null
      ? `${radio ? 'stops' : 'pauses'} at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : 'stops after this track'
  const label = on ? `Sleep timer, ${when}` : 'Sleep timer'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          className={cn('rounded-full', className, on && 'text-primary')}
        >
          <Moon className={cn(on && 'fill-current')} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          // A running timer is none of the choices: picking one again starts it anew.
          value={at !== null ? '' : on ? 'track' : 'off'}
          onValueChange={(v) => setSleep(v === 'off' ? null : v === 'track' ? v : Number(v))}
        >
          <DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
          {MINUTES.map((m) => (
            <DropdownMenuRadioItem key={m} value={String(m)}>
              In {m} minutes
            </DropdownMenuRadioItem>
          ))}
          {!radio && <DropdownMenuRadioItem value="track">When this track ends</DropdownMenuRadioItem>}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
