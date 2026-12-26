import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useUserSettings } from '@/features/tracks/columns'
import { putUserSetting } from '@/lib/user-settings'

export const BACKGROUND_GRID = 'ui.background_grid'

/** Drawn in index.css ([data-grid]). */
const PATTERNS = {
  squares: 'Squares',
  dots: 'Dots',
  lines: 'Lines',
  diagonals: 'Diagonals',
  diamonds: 'Diamonds',
} as const
type Pattern = keyof typeof PATTERNS

/** A pattern drawn in the accent on the app's backgrounds; the squares are STATIC's (SquareGrid.kt). */
export type GridLook = { on: boolean; pattern: Pattern; size: number; width: number; opacity: number }
export const GRID_DEFAULT: GridLook = { on: false, pattern: 'squares', size: 28, width: 1, opacity: 1 }
const RANGES = {
  size: { min: 12, max: 64, step: 2, label: 'Spacing', unit: 'px' },
  width: { min: 0.5, max: 4, step: 0.5, label: 'Line width', unit: 'px' },
  opacity: { min: 0.05, max: 1, step: 0.05, label: 'Opacity', unit: '' },
} as const

const label = (k: keyof typeof RANGES, p: Pattern) =>
  p === 'squares' && k === 'size'
    ? 'Square size'
    : p === 'dots' && k === 'width'
      ? 'Dot size'
      : RANGES[k].label

const clamp = (v: unknown, k: keyof typeof RANGES) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(RANGES[k].max, Math.max(RANGES[k].min, v))
    : GRID_DEFAULT[k]

export function useGridLook(): [GridLook, (next: GridLook) => void] {
  const qc = useQueryClient()
  const v = useUserSettings().data?.[BACKGROUND_GRID] as Partial<GridLook> | undefined
  const look: GridLook = {
    on: v?.on === true,
    pattern: v?.pattern && Object.hasOwn(PATTERNS, v.pattern) ? v.pattern : GRID_DEFAULT.pattern,
    size: clamp(v?.size, 'size'),
    width: clamp(v?.width, 'width'),
    opacity: clamp(v?.opacity, 'opacity'),
  }
  const set = (next: GridLook) => {
    // A settings read already on its way would put the old look back.
    void qc.cancelQueries({ queryKey: ['user-settings'] })
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({
      ...old,
      [BACKGROUND_GRID]: next,
    }))
    void putUserSetting(BACKGROUND_GRID, next).catch(() => undefined)
  }
  return [look, set]
}

/** Puts the pattern on (index.css .grid-bg, on the page and panel backgrounds) while it is on. */
export function BackgroundGrid() {
  const [{ on, pattern, size, width, opacity }] = useGridLook()
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('grid-on', on)
    root.dataset.grid = pattern
    root.style.setProperty('--grid-size', `${size}px`)
    root.style.setProperty('--grid-width', `${width}px`)
    root.style.setProperty('--grid-opacity', `${opacity * 100}%`)
    return () => root.classList.remove('grid-on')
  }, [on, pattern, size, width, opacity])
  return null
}

/** Settings, Appearance: the switch, the patterns, and the sizes behind Adjust pattern. */
export function BackgroundGridSetting() {
  const [look, set] = useGridLook()
  const [adjust, setAdjust] = useState(false)
  return (
    <div className="flex max-w-sm flex-col gap-3">
      <label className="flex items-center justify-between gap-3 text-sm font-semibold">
        Show background pattern
        <input
          type="checkbox"
          role="switch"
          checked={look.on}
          onChange={(e) => set({ ...look, on: e.target.checked })}
          className="size-5 accent-[var(--krill-accent)]"
        />
      </label>
      {look.on && (
        <div role="radiogroup" aria-label="Pattern" className="flex gap-2">
          {(Object.keys(PATTERNS) as Pattern[]).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={look.pattern === p}
              aria-label={PATTERNS[p]}
              title={PATTERNS[p]}
              data-grid={p}
              onClick={() => set({ ...look, pattern: p })}
              className="grid-swatch size-11 rounded-lg border-2 border-outline bg-surface-raised aria-checked:shadow-hard-sm aria-checked:outline-3 aria-checked:outline-offset-2 aria-checked:outline-ring"
            />
          ))}
        </div>
      )}
      {look.on && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          aria-expanded={adjust}
          onClick={() => setAdjust(!adjust)}
        >
          {adjust ? 'Hide' : 'Adjust pattern'}
        </Button>
      )}
      {look.on && adjust && (
        <div className="flex flex-col gap-3">
          {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => {
            const r = RANGES[k]
            return (
              <label key={k} className="flex items-center justify-between gap-3 text-[13px] font-medium">
                <span>
                  {label(k, look.pattern)}{' '}
                  <span className="text-muted-foreground tabular-nums">
                    {k === 'opacity' ? `${Math.round(look[k] * 100)}%` : `${look[k]}${r.unit}`}
                  </span>
                </span>
                <input
                  type="range"
                  min={r.min}
                  max={r.max}
                  step={r.step}
                  value={look[k]}
                  onChange={(e) => set({ ...look, [k]: Number(e.target.value) })}
                  className="w-40 accent-[var(--krill-accent)]"
                />
              </label>
            )
          })}
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() => set({ ...GRID_DEFAULT, on: true, pattern: look.pattern })}
          >
            Reset
          </Button>
        </div>
      )}
    </div>
  )
}
