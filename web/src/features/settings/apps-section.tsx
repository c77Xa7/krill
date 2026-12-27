import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Monitor, Smartphone, Trash2 } from 'lucide-react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { call } from '@/features/auth/api'
import { formatBytes } from '@/features/downloads/api'
import { absolute } from '@/features/player'
import { Section } from '@/features/settings/section'
import { getClient } from '@/lib/connection'
import { isNative } from '@/lib/platform'

const api = () => getClient()

/** The Android, Windows and Linux apps from this server (T11.7, T12.3) and the devices signed in with
 * device tokens (PROJECT.md 6.1: revocable from settings). */
export function AppsSection() {
  const qc = useQueryClient()
  const app = useQuery({ queryKey: ['apps', 'android'], queryFn: () => call(api().GET('/api/apps/android')) })
  const windows = useQuery({
    queryKey: ['apps', 'windows'],
    queryFn: () => call(api().GET('/api/apps/windows')),
  })
  const linux = useQuery({
    queryKey: ['apps', 'linux'],
    queryFn: () => call(api().GET('/api/apps/linux')),
  })
  const devices = useQuery({
    queryKey: ['device-tokens'],
    queryFn: () => call(api().GET('/api/auth/device-tokens')),
  })
  const revoke = useMutation({
    mutationFn: async (d: { id: number; name: string | null }) => {
      if (!confirm(`Sign out “${d.name ?? 'Unnamed device'}”? It needs your password to sign in again.`))
        return
      await call(api().DELETE('/api/auth/device-tokens/{token_id}', { params: { path: { token_id: d.id } } }))
      toast.success('Device signed out')
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['device-tokens'] }),
    onError: (e) => toast.error(e.message),
  })
  const date = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString() : 'never')
  return (
    <Section
      title="Apps and Devices"
      description="Krill for Android plays offline and in Android Auto; Krill for Windows and Linux adds media keys and the system’s media controls. Each phone or PC signed in has its own device token; sign one out here if it is lost."
    >
      {/* Not in the Android app itself: Google Play forbids an app updating in any other way than through it. */}
      {!isNative() && (
        <p className="text-sm">
          {app.data?.available ? (
            <>
              <a href={absolute('/download')} className="font-semibold underline">
                Get Krill for Android {app.data.version}
              </a>{' '}
              <span className="text-muted-foreground">
                ({formatBytes(app.data.size ?? 0)}), Android 10 or later.
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">No Android app on this server.</span>
          )}
        </p>
      )}
      <p className="text-sm">
        {windows.data?.available ? (
          <>
            <a href={absolute('/download')} className="font-semibold underline">
              Get Krill for Windows {windows.data.version}
            </a>{' '}
            <span className="text-muted-foreground">
              ({formatBytes(windows.data.size ?? 0)}), Windows 11 or Windows 10 22H2, 64-bit.
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">
            No Windows app on this server yet. Copy the installer from the GitHub release into the server’s
            downloads folder (docs/windows.md).
          </span>
        )}
      </p>
      <p className="text-sm">
        {linux.data?.available ? (
          <>
            <a href={absolute('/download')} className="font-semibold underline">
              Get Krill for Linux {linux.data.version}
            </a>{' '}
            <span className="text-muted-foreground">
              ({formatBytes(linux.data.size ?? 0)}), 64-bit: Ubuntu, Debian, Mint and others.
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">No Linux app on this server yet (docs/linux.md).</span>
        )}
      </p>
      <ul aria-label="Signed-in devices" className="flex flex-col gap-2">
        {devices.data?.length === 0 && (
          <li className="text-sm text-muted-foreground">No devices signed in.</li>
        )}
        {devices.data?.map((d) => (
          <li
            key={d.id}
            className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised px-3 py-2"
          >
            {/Windows|Linux/.test(d.name ?? '') ? (
              <Monitor className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <Smartphone className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{d.name ?? 'Unnamed device'}</span>
              <span className="block text-[13px] text-muted-foreground">
                Signed in {date(d.created_at)} · last used {date(d.last_used_at)}
              </span>
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Sign out ${d.name ?? 'Unnamed device'}`}
              title="Sign out this device"
              onClick={() => revoke.mutate(d)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  )
}
