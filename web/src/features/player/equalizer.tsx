import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { player, usePlayer } from '@/features/player'
import {
  BUILT_IN_PRESETS,
  EQ_BANDS,
  EQ_MAX_DB,
  autoPreamp,
  cleanPresets,
  isBuiltIn,
  type EqPreset,
  type EqSettings,
} from '@/features/player/eq'
import { useUserSettings } from '@/features/tracks/columns'
import { putUserSetting } from '@/lib/user-settings'
import { cn } from '@/lib/utils'

/** Saved presets live in the user's server settings, so every device has them (T14.1). */
const KEY = 'ui.eq_presets'

function useUserPresets(): [EqPreset[], (next: EqPreset[]) => Promise<void>] {
  const qc = useQueryClient()
  const settings = useUserSettings()
  const presets = cleanPresets(settings.data?.[KEY])
  const save = async (next: EqPreset[]) => {
    await putUserSetting(KEY, next)
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [KEY]: next }))
  }
  return [presets, save]
}

const fmtDb = (v: number) => `${v > 0 ? '+' : ''}${Number.isInteger(v) ? v : v.toFixed(1)}`
const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`)

/** One chunky outlined bar (DESIGN.md 4): accent fill from the 0 dB line, a native range input
 * on top for pointer, touch and keyboard. */
function BandSlider({
  label,
  name,
  value,
  onChange,
}: {
  label: string
  name: string
  value: number
  onChange: (v: number) => void
}) {
  const half = (Math.abs(value) / EQ_MAX_DB) * 50
  return (
    <div className="flex min-w-0 flex-col items-center gap-1">
      <span className="font-mono text-[10px] tabular-nums" aria-hidden="true">
        {fmtDb(value)}
      </span>
      <span className="relative h-36 w-full max-w-7 rounded-md border-2 border-outline bg-surface-raised has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring">
        <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-outline" aria-hidden="true" />
        <span
          className="absolute inset-x-0 bg-primary"
          style={value >= 0 ? { bottom: '50%', height: `${half}%` } : { top: '50%', height: `${half}%` }}
          aria-hidden="true"
        />
        <span
          className="absolute -inset-x-1 h-2.5 -translate-y-1/2 rounded-sm border-2 border-outline bg-foreground"
          style={{ top: `${50 - (value / EQ_MAX_DB) * 50}%` }}
          aria-hidden="true"
        />
        <input
          type="range"
          aria-label={name}
          aria-valuetext={`${fmtDb(value)} dB`}
          min={-EQ_MAX_DB}
          max={EQ_MAX_DB}
          step={1}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [direction:rtl] [writing-mode:vertical-lr]"
        />
      </span>
      <span className="font-mono text-[10px] text-muted-foreground" aria-hidden="true">
        {label}
      </span>
    </div>
  )
}

/** The equalizer (T14.4): an overlay on the context panel on desktop, a sheet on phones. The
 * curve and the active preset belong to this device; saved presets to the user. */
export function EqualizerPanel() {
  const eq = usePlayer().equalizer
  const [userPresets, savePresets] = useUserPresets()
  const [naming, setNaming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const all = [...BUILT_IN_PRESETS, ...userPresets]
  const active = all.find((p) => p.name === eq.preset)
  const isUser = !!active && !isBuiltIn(active.name)
  const applied = autoPreamp(eq)

  // Changing the curve turns the equalizer on.
  const set = (patch: Partial<EqSettings>) => player.setEqualizer({ ...eq, enabled: true, ...patch })
  const choose = (name: string) => {
    const p = all.find((x) => x.name === name)
    if (p) set({ preset: p.name, preamp: p.preamp, gains: [...p.gains] })
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    const name = (naming ?? '').trim()
    if (!name) return setError('Give the preset a name.')
    if (name.length > 40) return setError('Use 40 characters or fewer.')
    if (isBuiltIn(name)) return setError('That is the name of a built-in preset.')
    const next = [
      ...userPresets.filter((p) => p.name.toLowerCase() !== name.toLowerCase()),
      { name, preamp: eq.preamp, gains: [...eq.gains] },
    ]
    try {
      await savePresets(next)
      player.setEqualizer({ ...eq, preset: name })
      setNaming(null)
      setError(null)
      toast.success(`Saved “${name}”`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the preset.')
    }
  }

  async function remove() {
    if (!active || !isUser) return
    try {
      await savePresets(userPresets.filter((p) => p.name !== active.name))
      player.setEqualizer({ ...eq, preset: null })
      toast.success(`Deleted “${active.name}”`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete the preset.')
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] text-muted-foreground">Applies to this device.</p>
        <Button
          size="sm"
          variant={eq.enabled ? 'default' : 'outline'}
          aria-pressed={eq.enabled}
          aria-label="Equalizer on"
          onClick={() => player.setEqualizer({ ...eq, enabled: !eq.enabled })}
          className="rounded-full"
        >
          {eq.enabled ? 'On' : 'Off'}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="eq-preset" className="text-[13px] font-medium">
          Preset
        </label>
        <Select
          size="sm"
          id="eq-preset"
          value={active?.name ?? ''}
          onChange={(e) => choose(e.target.value)}
          className="min-w-0 flex-1"
        >
          {!active && <option value="">Custom</option>}
          <optgroup label="Built-in">
            {BUILT_IN_PRESETS.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </optgroup>
          {userPresets.length > 0 && (
            <optgroup label="Yours">
              {userPresets.map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
            </optgroup>
          )}
        </Select>
      </div>
      <div
        role="group"
        aria-label="Bands"
        className={cn('grid grid-cols-[repeat(11,minmax(0,1fr))] gap-1', !eq.enabled && 'opacity-60')}
      >
        <BandSlider
          label="Pre"
          name="Preamp"
          value={eq.preamp}
          onChange={(v) => set({ preset: null, preamp: v })}
        />
        {EQ_BANDS.map((f, i) => (
          <BandSlider
            key={f}
            label={fmtHz(f)}
            name={f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`}
            value={eq.gains[i]}
            onChange={(v) => set({ preset: null, gains: eq.gains.map((g, j) => (j === i ? v : g)) })}
          />
        ))}
      </div>
      {eq.enabled && applied < eq.preamp - 0.05 && (
        <p className="text-[13px] text-muted-foreground">
          Preamp lowered to {fmtDb(applied)} dB so boosted bands do not clip.
        </p>
      )}
      {naming === null ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setNaming(isUser ? (active?.name ?? '') : '')}>
            Save as preset
          </Button>
          {isUser && (
            <Button size="sm" variant="outline" onClick={() => void remove()}>
              Delete preset
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => choose('Flat')}>
            Reset
          </Button>
        </div>
      ) : (
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-2" aria-label="Save preset">
          <label htmlFor="eq-name" className="text-[13px] font-medium">
            Preset name
          </label>
          <Input
            size="sm"
            id="eq-name"
            value={naming}
            maxLength={40}
            autoFocus
            aria-invalid={!!error}
            aria-describedby={error ? 'eq-name-error' : undefined}
            onChange={(e) => setNaming(e.target.value)}
          />
          {error && (
            <p id="eq-name-error" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button size="sm" type="submit">
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setNaming(null)
                setError(null)
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
