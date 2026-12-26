import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { plural } from '@/features/library/format'
import { player } from '@/features/player'
import { Section } from '@/features/settings/section'
import { isOwner } from '@/lib/profile'
import {
  BITRATES,
  FORMATS,
  devicePrefs,
  getTranscodeSettings,
  getTranscodeStatus,
  putTranscodeSettings,
  useDevicePrefs,
  type Bitrate,
  type DevicePrefs,
  type Format,
  type TranscodeSettings,
} from '@/features/transcode/api'

const POLICIES: [DevicePrefs['policy'], string][] = [
  ['never', 'Never'],
  ['mobile', 'On mobile data only'],
  ['always', 'Always'],
]
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0)} MB`

/** T9.1-T9.3: the server switch and defaults, this device's policy, and active transcodes. */
export function TranscodeSection() {
  return (
    <div id="transcoding">
      <Section
        title="Transcoding"
        description="Send smaller files to devices on slow connections. Off by default: every device gets the original file. When it is on, each device chooses for itself, and whatever plays shows Original or Transcoded with the format and bitrate."
      >
        {isOwner() && <ServerSettings />}
        <DeviceSettings />
        <ActiveTranscodes />
      </Section>
    </div>
  )
}

function ServerSettings() {
  const settings = useQuery({ queryKey: ['transcode-settings'], queryFn: getTranscodeSettings })
  return settings.data ? <ServerForm initial={settings.data} /> : null
}

function ServerForm({ initial }: { initial: TranscodeSettings }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState(initial)
  const save = useMutation({
    mutationFn: putTranscodeSettings,
    onSuccess: (s) => {
      qc.setQueryData(['transcode-settings'], s)
      void qc.invalidateQueries({ queryKey: ['transcode-decisions'] })
      void qc.invalidateQueries({ queryKey: ['transcode-status'] })
      player.reloadStreams()
      toast.success('Saved')
    },
    onError: (e) => toast.error(e.message),
  })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(draft)
  }
  return (
    <form onSubmit={onSubmit} className="flex max-w-xl flex-col gap-4" aria-label="Server transcoding">
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Allow transcoding on this server</span>
          <span className="block text-muted-foreground">
            Uses ffmpeg, at most one transcode per CPU core. Lossy files already at or below the target
            bitrate are always sent as they are.
          </span>
        </span>
      </label>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tc-format">Default format</Label>
          <Select
            id="tc-format"
            value={draft.format}
            onChange={(e) => setDraft({ ...draft, format: e.target.value as Format })}
          >
            {FORMATS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tc-bitrate">Default bitrate</Label>
          <Select
            id="tc-bitrate"
            value={draft.bitrate}
            onChange={(e) => setDraft({ ...draft, bitrate: Number(e.target.value) as Bitrate })}
          >
            {BITRATES.map((b) => (
              <option key={b} value={b}>
                {b} kbps
              </option>
            ))}
          </Select>
        </div>
        <div className="flex w-40 flex-col gap-1.5">
          <Label htmlFor="tc-cache">Cache size (MB)</Label>
          <Input
            id="tc-cache"
            type="number"
            min={100}
            max={1000000}
            value={draft.cache_limit_mb}
            onChange={(e) => setDraft({ ...draft, cache_limit_mb: Number(e.target.value) })}
          />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        The defaults apply to devices that pick none and to Subsonic apps that ask only for a bit rate limit.
      </p>
      <div>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  )
}

function DeviceSettings() {
  const prefs = useDevicePrefs()
  const set = (patch: Partial<DevicePrefs>) => devicePrefs.set({ ...prefs, ...patch })
  return (
    <fieldset className="flex max-w-xl flex-col gap-3">
      <legend className="mb-2 font-medium">This Device</legend>
      <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="Transcode on this device">
        {POLICIES.map(([policy, text]) => (
          <label key={policy} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="transcode-policy"
              checked={prefs.policy === policy}
              onChange={() => set({ policy })}
              className="size-4 accent-[var(--krill-accent)]"
            />
            {text}
          </label>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        “On mobile data only” needs a browser that can tell when it is on mobile data (Chrome on Android);
        elsewhere it sends the original file.
      </p>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tc-device-format">Format</Label>
          <Select
            id="tc-device-format"
            value={prefs.format ?? ''}
            disabled={prefs.policy === 'never'}
            onChange={(e) => set({ format: (e.target.value || null) as Format | null })}
          >
            <option value="">Server default</option>
            {FORMATS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="tc-device-bitrate">Bitrate</Label>
          <Select
            id="tc-device-bitrate"
            value={prefs.bitrate ?? ''}
            disabled={prefs.policy === 'never'}
            onChange={(e) => set({ bitrate: e.target.value ? (Number(e.target.value) as Bitrate) : null })}
          >
            <option value="">Server default</option>
            {BITRATES.map((b) => (
              <option key={b} value={b}>
                {b} kbps
              </option>
            ))}
          </Select>
        </div>
      </div>
    </fieldset>
  )
}

function ActiveTranscodes() {
  const status = useQuery({
    queryKey: ['transcode-status'],
    queryFn: getTranscodeStatus,
    refetchInterval: 3000,
  })
  const s = status.data
  if (!s) return null
  return (
    <section aria-labelledby="tc-active" className="flex max-w-xl flex-col gap-2">
      <h3 id="tc-active" className="font-medium">
        Active Transcodes
      </h3>
      {s.active.length ? (
        <ul className="flex flex-col gap-2" aria-label="Active transcodes">
          {s.active.map((a) => (
            <li key={a.job_id} className="rounded-lg border-2 border-outline bg-surface-raised p-3">
              <p className="truncate font-semibold">
                {a.title ?? 'Untitled'}
                {a.artist && <span className="font-normal text-muted-foreground"> · {a.artist}</span>}
              </p>
              <p className="font-mono text-[12px] text-muted-foreground">
                {a.label} · {a.status === 'running' ? 'transcoding' : 'waiting'}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing is being transcoded right now.</p>
      )}
      <p className="font-mono text-[12px] text-muted-foreground">
        Cache: {plural(s.cache_files, 'file')} · {mb(s.cache_bytes)} of {mb(s.cache_limit_bytes)}
      </p>
    </section>
  )
}
