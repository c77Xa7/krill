import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useState, type CSSProperties } from 'react'

import { Button } from '@/components/ui/button'
import { ColorPicker } from '@/components/ui/color-picker'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { BackgroundGridSetting } from '@/features/settings/background-grid'
import { PLAYER_ACCENT, usePlayerAccent } from '@/features/settings/player-accent'
import { Section } from '@/features/settings/section'
import { ModeSwitch } from '@/features/shell/mode-switch'
import { motionStore, type Motion } from '@/lib/motion'
import {
  DARK_GREY,
  PRESETS,
  accentForeground,
  accentOf,
  accentWarning,
  isHex,
  useTheme,
  type ResolvedMode,
} from '@/lib/theme'
import { toastStyle, type ToastStyle } from '@/lib/toast'
import { putUserSetting } from '@/lib/user-settings'
import { cn } from '@/lib/utils'

/** Inline variables that render a subtree in one mode with one accent. */
export function modeStyle(hex: string): CSSProperties {
  return { '--krill-accent': hex, '--krill-accent-fg': accentForeground(hex) } as CSSProperties
}

export function AppearanceSection() {
  return (
    <Section
      title="Theme"
      description="Pick a mode, a style and an accent for each mode. Lively has bolder lines and shadows and big blocks of colour: press it again for new colours. Its accent is dark grey until you pick another. Your choice follows you to every device you sign in on."
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-56">
          <ModeSwitch />
        </div>
        <LookSwitch />
      </div>
      <MainColorSwitch />
      <div className="grid gap-6 md:grid-cols-2">
        <AccentPicker mode="dark" />
        <AccentPicker mode="light" />
      </div>
      <PlayerAccentSwitch />
      <BackgroundGridSetting />
    </Section>
  )
}

function LookSwitch() {
  const { look, setLook } = useTheme()
  return (
    <Segmented
      label="Style"
      options={[
        { value: 'classic', label: 'Classic' },
        { value: 'lively', label: 'Lively' },
      ]}
      value={look ?? 'classic'}
      onChange={setLook}
    />
  )
}

/** Lively's extra: the panel behind the albums, tracks and so on in a colour too. */
function MainColorSwitch() {
  const { look, mainColor, setMainColor } = useTheme()
  if (look !== 'lively') return null
  return (
    <label className="flex w-fit items-center gap-2 text-sm font-semibold">
      <input
        type="checkbox"
        checked={!!mainColor}
        onChange={(e) => setMainColor(e.target.checked)}
        className="size-5 accent-[var(--krill-accent)]"
      />
      Colour the main panel too
    </label>
  )
}

/** Now playing bar (the desktop player bar and the phone's mini player): plain, or the accent. */
function PlayerAccentSwitch() {
  const qc = useQueryClient()
  const on = usePlayerAccent()
  return (
    <div className="flex max-w-sm flex-wrap items-center justify-between gap-3 text-sm font-semibold">
      Now playing bar
      <Segmented
        size="sm"
        label="Now playing bar"
        options={[
          { value: 'plain', label: 'Plain' },
          { value: 'accent', label: 'Accent' },
        ]}
        value={on ? 'accent' : 'plain'}
        onChange={(v) => {
          const value = v === 'accent'
          qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({
            ...old,
            [PLAYER_ACCENT]: value,
          }))
          void putUserSetting(PLAYER_ACCENT, value).catch(() => undefined)
        }}
      />
    </div>
  )
}

const MOTION: { value: Motion; label: string }[] = [
  { value: 'system', label: 'Follow system' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

/** The one animations switch (lib/motion.ts). */
export function AnimationsSection() {
  const motion = motionStore.use()
  return (
    <Section
      title="Animations"
      description="Menus, dialogs and tabs move as they open and change. Follow system turns them off when this device asks for reduced motion (on Windows, “Show animations in Windows” off). On this device only."
    >
      <div>
        <Segmented label="Animations" options={MOTION} value={motion} onChange={(m) => motionStore.set(m)} />
      </div>
    </Section>
  )
}

const TOASTS: { value: ToastStyle; label: string }[] = [
  { value: 'toast', label: 'Message' },
  { value: 'bubble', label: 'Bubble' },
]

/** How a running job shows its progress (lib/toast.tsx). */
export function NotificationsSection() {
  const style = toastStyle.use()
  return (
    <Section
      title="Notifications"
      description="While Krill changes files: a message with a progress bar, or a small bubble that counts down the items left and turns green when it is done. Tap the bubble for the message, with Cancel or Undo. Errors always open. On this device only."
    >
      <div>
        <Segmented label="Notifications" options={TOASTS} value={style} onChange={(s) => toastStyle.set(s)} />
      </div>
    </Section>
  )
}

function AccentPicker({ mode }: { mode: ResolvedMode }) {
  const theme = useTheme()
  const { setAccent } = theme
  const current = accentOf(theme, mode)
  const [draft, setDraft] = useState(current)
  const [lastCurrent, setLastCurrent] = useState(current)
  if (current !== lastCurrent) {
    // Keep the text box in step when a preset or another device changes the accent.
    setLastCurrent(current)
    setDraft(current)
  }
  const own = PRESETS.filter((p) => !p.modes || p.modes.includes(mode))
  const presets =
    theme.look === 'lively'
      ? [{ name: 'Dark Grey', hex: DARK_GREY }, ...own.filter((p) => p.hex !== DARK_GREY)]
      : own
  const isPreset = presets.some((p) => p.hex.toLowerCase() === current.toLowerCase())
  // Presets are the design's own colours; only custom colours get the contrast check (DESIGN.md 1.3).
  const warning = isPreset && isHex(draft) ? null : accentWarning(isHex(draft) ? draft : current, mode)
  const label = mode === 'dark' ? 'Dark mode accent' : 'Light mode accent'

  return (
    <fieldset
      className={cn(mode, 'panel flex flex-col gap-4 p-4 text-foreground')}
      style={modeStyle(current)}
    >
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-bold" aria-hidden="true">
          {label}
        </h3>
        <Button size="sm" tabIndex={-1} aria-hidden="true">
          Preview
        </Button>
      </div>
      <div role="radiogroup" aria-label={`${label} presets`} className="flex flex-wrap gap-2">
        {presets.map((p) => {
          const selected = p.hex.toLowerCase() === current.toLowerCase()
          return (
            <button
              key={p.name}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={p.name}
              title={p.name}
              onClick={() => setAccent(mode, p.hex)}
              className={cn(
                'flex size-9 items-center justify-center rounded-full border-2 border-outline',
                selected && 'shadow-hard-sm',
              )}
              style={{ background: p.hex, color: accentForeground(p.hex) }}
            >
              {selected && <Check className="size-4" aria-hidden="true" />}
            </button>
          )
        })}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-[13px] font-medium">Custom</span>
        <ColorPicker
          label={`${label}: colour picker`}
          value={current}
          onChange={(hex) => setAccent(mode, hex)}
          className="size-9"
        />
        <Input
          value={draft}
          onChange={(e) => {
            const v = e.target.value.trim()
            setDraft(v)
            if (isHex(v)) setAccent(mode, v)
          }}
          aria-label={`${label}: hex value`}
          aria-invalid={!isHex(draft) || undefined}
          className="w-32 font-mono uppercase"
          maxLength={7}
          spellCheck={false}
        />
        {!isPreset && <span className="text-[13px] text-muted-foreground">Custom colour</span>}
      </div>
      {warning && (
        <p
          role="status"
          className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] text-warning-foreground"
        >
          {warning}
        </p>
      )}
    </fieldset>
  )
}
