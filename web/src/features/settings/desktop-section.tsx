import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Section } from '@/features/settings/section'
import { autostart, minimiseToTray } from '@/lib/desktop'
import { desktopSystem, isDesktop } from '@/lib/platform'

/** Settings → Windows app or Linux app (T12.2, T12.3). Only there. */
export function DesktopSection() {
  return isDesktop() ? <DesktopSettings /> : null
}

function DesktopSettings() {
  const system = desktopSystem()
  const linux = system === 'Linux'
  const qc = useQueryClient()
  const tray = minimiseToTray.use()
  const started = useQuery({ queryKey: ['desktop', 'autostart'], queryFn: autostart.isEnabled })
  // Shown at once: React would otherwise put the box back until the mutation's state arrives.
  const [asked, setAsked] = useState<boolean | null>(null)
  const setStart = useMutation({
    mutationFn: autostart.set,
    onSuccess: (_, on) => qc.setQueryData(['desktop', 'autostart'], on),
    onSettled: () => setAsked(null),
    onError: () => {
      toast.error(`${system} didn’t accept the change.`)
      void qc.invalidateQueries({ queryKey: ['desktop', 'autostart'] })
    },
  })
  return (
    <Section
      title={`${system} App`}
      description={`Media keys and the ${linux ? 'desktop’s' : 'Windows'} media controls play, pause and skip, also while Krill is in the background.`}
    >
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={asked ?? started.data ?? false}
          disabled={!started.isSuccess || setStart.isPending}
          onChange={(e) => {
            setAsked(e.target.checked)
            setStart.mutate(e.target.checked)
          }}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">{linux ? 'Start when you sign in' : 'Start with Windows'}</span>
          <span className="block text-muted-foreground">
            Krill opens minimised when you sign in to {linux ? 'this computer' : 'Windows'}.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={tray}
          onChange={(e) => minimiseToTray.set(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Minimise to the notification area</span>
          <span className="block text-muted-foreground">
            Minimising hides Krill next to the clock and the music keeps playing. Click the Krill icon there
            to bring it back.
            {linux && ' On a desktop that shows no such icons (GNOME), start Krill again instead.'}
          </span>
        </span>
      </label>
    </Section>
  )
}
