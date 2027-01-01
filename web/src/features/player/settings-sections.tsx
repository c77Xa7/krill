import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { openExternal } from '@/lib/desktop'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { call } from '@/features/auth/api'
import { player, usePlayer } from '@/features/player'
import { BitPerfectSetting } from '@/features/player/bit-perfect'
import { ExclusiveSetting } from '@/features/player/exclusive-setting'
import { castEnabled } from '@/features/player/cast'
import type { ReplayGainMode } from '@/features/player/rules'
import { Section } from '@/features/settings/section'
import { getClient } from '@/lib/connection'
import { desktopSystem, isDesktop, isNative } from '@/lib/platform'

const MODES: [ReplayGainMode, string][] = [
  ['off', 'Off'],
  ['track', 'Track'],
  ['album', 'Album'],
]

const FADES = [2, 4, 6, 8, 10, 12]

/** ReplayGain and casting are per-device settings kept with the player. */
export function PlaybackSection() {
  const { replayGain: rg, autoDj, crossfade } = usePlayer()
  const cast = castEnabled.use()
  return (
    <Section
      title="Playback"
      description="ReplayGain evens out loudness between tracks using the gain tags in your files, or for files without them the loudness Krill measured (Settings, Scanning). Album mode keeps the loudness differences within an album. These settings apply to this device."
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-medium">ReplayGain</legend>
        <div className="flex flex-wrap gap-4">
          {MODES.map(([mode, text]) => (
            <label key={mode} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="replaygain"
                checked={rg.mode === mode}
                onChange={() => player.setReplayGain({ ...rg, mode })}
                className="size-4 accent-[var(--krill-accent)]"
              />
              {text}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex max-w-xs flex-col gap-1.5">
        <Label htmlFor="rg-preamp">Pre-amp (dB)</Label>
        <Input
          id="rg-preamp"
          type="number"
          min={-15}
          max={15}
          step={0.5}
          value={rg.preamp}
          disabled={rg.mode === 'off'}
          onChange={(e) => {
            const v = Number(e.target.value)
            if (Number.isFinite(v)) player.setReplayGain({ ...rg, preamp: Math.max(-15, Math.min(15, v)) })
          }}
        />
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={rg.preventClipping}
          disabled={rg.mode === 'off'}
          onChange={(e) => player.setReplayGain({ ...rg, preventClipping: e.target.checked })}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Prevent clipping</span>
          <span className="block text-muted-foreground">Lower the gain when a track’s peak would clip.</span>
        </span>
      </label>
      <div className="flex max-w-sm flex-col gap-1.5">
        <Label htmlFor="crossfade">Crossfade</Label>
        <Select
          id="crossfade"
          aria-describedby="crossfade-help"
          value={crossfade}
          onChange={(e) => player.setCrossfade(Number(e.target.value))}
        >
          <option value={0}>Off</option>
          {FADES.map((s) => (
            <option key={s} value={s}>
              {s} seconds
            </option>
          ))}
        </Select>
        <p id="crossfade-help" className="text-[13px] text-muted-foreground">
          One track runs into the next. Tracks of the same album always follow without a gap instead. Not on a
          Chromecast{isNative() ? '' : ', nor with tracks over 12 minutes'}.
        </p>
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={autoDj}
          onChange={(e) => player.setAutoDj(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Auto-DJ</span>
          <span className="block text-muted-foreground">
            When the queue runs out, go on with tracks from your library that go with what you played. They
            are picked by genre, artist, year, your ratings and your plays.
          </span>
        </span>
      </label>
      {isNative() && <BitPerfectSetting />}
      {isDesktop() && desktopSystem() === 'Windows' && <ExclusiveSetting />}
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={cast}
          onChange={(e) => castEnabled.set(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Chromecast</span>
          <span className="block text-muted-foreground">
            Show the cast button in the player and on Now playing, to play on a Chromecast or a speaker with
            Chromecast built in.
          </span>
        </span>
      </label>
    </Section>
  )
}

const scrobbleStatus = () => call(getClient().GET('/api/scrobble'))

/** ListenBrainz and Last.fm. Off until the user links an account. Tokens are never shown again. */
export function ScrobbleSection() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['scrobble'], queryFn: scrobbleStatus })
  const [lbToken, setLbToken] = useState('')
  const [lastfm, setLastfm] = useState<{ token: string; url: string } | null>(null)
  const done = (s: Awaited<ReturnType<typeof scrobbleStatus>>) => qc.setQueryData(['scrobble'], s)
  const onError = (e: Error) => toast.error(e.message)

  const linkLb = useMutation({
    mutationFn: () =>
      call(getClient().PUT('/api/scrobble/listenbrainz', { body: { token: lbToken.trim() } })),
    onSuccess: (s) => {
      done(s)
      setLbToken('')
      toast.success('ListenBrainz linked')
    },
    onError,
  })
  const startLf = useMutation({
    mutationFn: () => call(getClient().POST('/api/scrobble/lastfm/start')),
    onSuccess: (r) => {
      setLastfm(r)
      openExternal(r.url)
    },
    onError,
  })
  const completeLf = useMutation({
    mutationFn: (token: string) =>
      call(getClient().POST('/api/scrobble/lastfm/complete', { body: { token } })),
    onSuccess: (s) => {
      done(s)
      setLastfm(null)
      toast.success('Last.fm linked')
    },
    onError,
  })
  const toggle = useMutation({
    mutationFn: ({ svc, enabled }: { svc: 'listenbrainz' | 'lastfm'; enabled: boolean }) =>
      call(getClient().PATCH('/api/scrobble/{svc}', { params: { path: { svc } }, body: { enabled } })),
    onSuccess: done,
    onError,
  })
  const unlink = useMutation({
    mutationFn: (svc: 'listenbrainz' | 'lastfm') =>
      call(getClient().DELETE('/api/scrobble/{svc}', { params: { path: { svc } } })),
    onSuccess: done,
    onError,
  })

  function onLb(e: FormEvent) {
    e.preventDefault()
    if (lbToken.trim().length >= 8) linkLb.mutate()
  }

  const acct = (svc: 'listenbrainz' | 'lastfm') => status.data?.accounts.find((a) => a.service === svc)
  const name = { listenbrainz: 'ListenBrainz', lastfm: 'Last.fm' }

  function linked(svc: 'listenbrainz' | 'lastfm') {
    const a = acct(svc)
    if (!a?.linked) return null
    return (
      <div className="flex flex-col gap-2 rounded-lg border-2 border-outline bg-surface-raised p-3 text-sm">
        <p>
          <span className="font-medium">{name[svc]}</span> linked{a.username ? ` as ${a.username}` : ''}.
          {a.pending > 0 && ` ${a.pending} waiting to send.`}
          {a.failed > 0 && ` ${a.failed} rejected.`}
        </p>
        {a.last_error && <p className="text-muted-foreground">Last error: {a.last_error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={a.enabled}
              onChange={(e) => toggle.mutate({ svc, enabled: e.target.checked })}
              className="size-4 accent-[var(--krill-accent)]"
            />
            Send listens
          </label>
          <Button variant="outline" size="sm" onClick={() => unlink.mutate(svc)}>
            Unlink
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Section
      title="Scrobbling"
      description="Send what you listen to ListenBrainz or Last.fm. Off until you link an account. Listens wait on the server and are retried if a service is down."
    >
      {status.isError && <p className="text-muted-foreground">{status.error.message}</p>}
      {status.data && (
        <>
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">ListenBrainz</h3>
            {acct('listenbrainz')?.linked ? (
              linked('listenbrainz')
            ) : (
              <form onSubmit={onLb} className="flex max-w-md flex-col gap-1.5">
                <Label htmlFor="lb-token">User token</Label>
                <p className="text-[13px] text-muted-foreground">
                  Find it on your ListenBrainz settings page.
                </p>
                <div className="flex gap-2">
                  <Input
                    id="lb-token"
                    type="password"
                    autoComplete="off"
                    value={lbToken}
                    onChange={(e) => setLbToken(e.target.value)}
                  />
                  <Button type="submit" disabled={lbToken.trim().length < 8 || linkLb.isPending}>
                    Link
                  </Button>
                </div>
              </form>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="font-medium">Last.fm</h3>
            {acct('lastfm')?.linked ? (
              linked('lastfm')
            ) : !status.data.lastfm_available ? (
              <p className="text-[13px] text-muted-foreground">
                The server has no Last.fm API key. Set LASTFM_API_KEY and LASTFM_API_SECRET to enable it.
              </p>
            ) : lastfm ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Allow Krill on the Last.fm page, then:</span>
                <Button
                  size="sm"
                  onClick={() => completeLf.mutate(lastfm.token)}
                  disabled={completeLf.isPending}
                >
                  I’ve allowed it
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={lastfm.url} target="_blank" rel="noopener noreferrer">
                    Open Last.fm again
                  </a>
                </Button>
              </div>
            ) : (
              <div>
                <Button variant="outline" onClick={() => startLf.mutate()} disabled={startLf.isPending}>
                  Link Last.fm
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </Section>
  )
}
