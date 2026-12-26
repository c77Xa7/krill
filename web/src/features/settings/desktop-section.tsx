import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { call } from '@/features/auth/api'
import { absolute } from '@/features/player'
import { Section } from '@/features/settings/section'
import { getClient } from '@/lib/connection'
import { appVersion, autostart, desktop, isNewer, minimiseToTray } from '@/lib/desktop'
import { desktopSystem, isDesktop } from '@/lib/platform'

/** The newer version of this app that the server offers, if any (T12.3: the server is the update
 * source while the repository is private). */
function useUpdate() {
  const version = useQuery({ queryKey: ['desktop', 'version'], queryFn: appVersion, staleTime: Infinity })
  const offered = useQuery({
    queryKey: ['apps', desktopSystem().toLowerCase()],
    queryFn: () =>
      call(
        desktopSystem() === 'Linux'
          ? getClient().GET('/api/apps/linux')
          : getClient().GET('/api/apps/windows'),
      ),
    enabled: version.isSuccess,
  })
  const newer =
    version.data &&
    offered.data?.available &&
    offered.data.version &&
    isNewer(offered.data.version, version.data)
      ? offered.data.version
      : null
  return { current: version.data, newer }
}

/** Linux has two kinds of package: the server's download page offers both. */
const downloadUpdate = () =>
  void desktop
    .openUrl(absolute(desktopSystem() === 'Linux' ? '/download' : '/download/windows.exe'))
    .catch(() => undefined)

/** Tells the desktop app once per start that the server has a newer version. Renders nothing. */
export function DesktopUpdateNotice() {
  return isDesktop() ? <UpdateToast /> : null
}

function UpdateToast() {
  const { newer } = useUpdate()
  useEffect(() => {
    if (!newer) return
    toast(`Krill for ${desktopSystem()} ${newer} is available`, {
      id: 'desktop-update',
      description: 'It installs over this one and keeps your settings.',
      action: { label: 'Download', onClick: downloadUpdate },
      duration: 15_000,
    })
  }, [newer])
  return null
}

/** Settings → Windows app or Linux app (T12.2, T12.3). Only there. */
export function DesktopSection() {
  return isDesktop() ? <DesktopSettings /> : null
}

function DesktopSettings() {
  const system = desktopSystem()
  const linux = system === 'Linux'
  const qc = useQueryClient()
  const tray = minimiseToTray.use()
  const { current, newer } = useUpdate()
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
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          Krill for {system} <span className="font-mono">{current ?? '…'}</span>
          {current && !newer && <span className="text-muted-foreground"> · up to date</span>}
        </span>
        {newer && (
          <>
            <span className="font-semibold">Version {newer} is available.</span>
            <Button size="sm" onClick={downloadUpdate}>
              Download update
            </Button>
          </>
        )}
      </div>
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
