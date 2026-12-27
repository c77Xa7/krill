import { useQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { call } from '@/features/auth/api'
import { absolute } from '@/features/player'
import { Section } from '@/features/settings/section'
import { getClient, useLocal } from '@/lib/connection'
import { appVersion, isNewer, openExternal } from '@/lib/desktop'
import { desktopSystem, isDesktop, isNative } from '@/lib/platform'

import { version as thisVersion } from '../../../package.json'

const NEWEST = 'https://api.github.com/repos/c77Xa7/krill/releases/latest'
const RELEASE = 'https://github.com/c77Xa7/krill/releases/latest'
const PLAY = 'https://play.google.com/store/apps/details?id=io.github.c77xa7.krill'

async function newestOnGitHub(): Promise<string> {
  const r = await fetch(NEWEST).catch(() => null)
  const tag = r?.ok ? ((await r.json()) as { tag_name?: unknown }).tag_name : null
  if (typeof tag !== 'string') throw new Error('GitHub could not be asked just now. Try again later.')
  return tag.replace(/^v/, '')
}

/** The newer version of this desktop app, if any, and where to get it. The user's own server is asked
 * by itself; GitHub only when `check` is called (PROJECT.md decision 216). */
export function useUpdate() {
  const linux = desktopSystem() === 'Linux'
  const local = useLocal()
  const version = useQuery({ queryKey: ['desktop', 'version'], queryFn: appVersion, staleTime: Infinity })
  const server = useQuery({
    queryKey: ['apps', desktopSystem().toLowerCase()],
    queryFn: () => call(linux ? getClient().GET('/api/apps/linux') : getClient().GET('/api/apps/windows')),
    enabled: version.isSuccess && !local,
  })
  const github = useQuery({
    queryKey: ['apps', 'github'],
    queryFn: newestOnGitHub,
    enabled: false,
    retry: false,
  })
  const newerThan = (a: string | null | undefined, b: string | undefined) => !!a && !!b && isNewer(a, b)
  const onServer = local ? null : server.data?.version
  const best = onServer && !newerThan(github.data, onServer) ? onServer : github.data
  // Linux has two kinds of package: both pages offer both.
  const from =
    best === onServer
      ? absolute(linux ? '/download' : '/download/windows.exe')
      : linux
        ? RELEASE
        : `${RELEASE}/download/Krill-Windows-App.exe`
  return {
    current: version.data,
    newer: newerThan(best, version.data) ? (best as string) : null,
    from,
    check: () => void github.refetch(),
    checking: github.isFetching,
    checked: github.isSuccess,
    error: github.isFetching ? null : github.error,
  }
}

/** Settings, Version History, in the apps: whether there is a newer one. */
export function UpdatesSection() {
  if (isDesktop()) return <DesktopUpdates />
  return isNative() ? <AndroidUpdates /> : null
}

function DesktopUpdates() {
  const { current, newer, from, check, checking, checked, error } = useUpdate()
  return (
    <Section title="Updates" description={`This is Krill for ${desktopSystem()} ${current ?? '…'}.`}>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {newer ? (
          <Button size="sm" onClick={() => openExternal(from)}>
            Download update
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={check} disabled={checking || !current}>
            {checking ? 'Checking…' : 'Check for updates'}
          </Button>
        )}
        <p role="status" className={error && !newer ? 'text-destructive' : undefined}>
          {newer
            ? `Version ${newer} is available. It installs over this one and keeps your settings.`
            : error
              ? error.message
              : checked && !checking && 'You have the newest version.'}
        </p>
      </div>
    </Section>
  )
}

/** Google Play forbids an app updating in any other way than through it. */
function AndroidUpdates() {
  return (
    <Section
      title="Updates"
      description={`This is Krill for Android ${thisVersion}. Updates come from Google Play, which shows Update there when there is a newer version.`}
    >
      <div>
        <Button size="sm" variant="outline" onClick={() => openExternal(PLAY)}>
          Check on Google Play
        </Button>
      </div>
    </Section>
  )
}
