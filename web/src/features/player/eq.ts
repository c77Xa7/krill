/**
 * The equalizer (M14, DESIGN.md 4): ten bands from 31 Hz to 16 kHz, ±12 dB, and a preamp.
 *
 * The curve is a chain of biquads: a low shelf at 31 Hz, peaking filters (one octave wide) from
 * 62 Hz to 8 kHz and a high shelf at 16 kHz. The formulas are the Web Audio specification's
 * (the RBJ cookbook with a shelf slope of 1), so the web engine's BiquadFilterNodes and the
 * Android processor (`Equalizer.kt`, checked against `eq-reference.json`) make the same curve.
 *
 * Pure, so it is unit tested; engines get a finished `EqCurve` from the Player.
 */

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const
export const EQ_MAX_DB = 12
/** One octave between bands: Q = √2 gives each peaking filter a one-octave bandwidth. */
export const EQ_Q = Math.SQRT2

export interface EqCurve {
  /** dB. In what the Player hands an engine, this is the preamp after clipping protection. */
  preamp: number
  /** dB per band, in EQ_BANDS order. */
  gains: number[]
}

export interface EqPreset extends EqCurve {
  name: string
}

/** What a device keeps (the active preset is per device, PROJECT.md decision 26). */
export interface EqSettings extends EqCurve {
  enabled: boolean
  /** Name of the preset the curve came from; null once a slider has moved it ("Custom"). */
  preset: string | null
}

const flat = () => EQ_BANDS.map(() => 0)
const preset = (name: string, gains: number[]): EqPreset => ({ name, preamp: 0, gains })

export const BUILT_IN_PRESETS: readonly EqPreset[] = [
  preset('Flat', flat()),
  preset('Bass Boost', [7, 6, 5, 3, 1, 0, 0, 0, 0, 0]),
  preset('Treble Boost', [0, 0, 0, 0, 0, 1, 3, 5, 6, 7]),
  preset('Vocal', [-2, -3, -2, 1, 3, 4, 3, 1, 0, -1]),
  preset('Rock', [5, 4, 3, 1, -1, -1, 1, 3, 4, 5]),
  preset('Pop', [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2]),
  preset('Jazz', [3, 2, 1, 2, -1, -1, 0, 1, 2, 3]),
  preset('Classical', [0, 0, 0, 0, 0, 0, -3, -3, -3, -5]),
  preset('Dance', [6, 5, 2, 0, 0, -2, -3, -3, 0, 0]),
]

export const defaultEq: EqSettings = { enabled: false, preset: 'Flat', preamp: 0, gains: flat() }

export const isBuiltIn = (name: string) =>
  BUILT_IN_PRESETS.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())

const clampDb = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, v)) : null

/** A curve from storage or the server, or null if it is not one. */
export function cleanCurve(v: unknown): EqCurve | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  const preamp = clampDb(o.preamp)
  if (preamp === null || !Array.isArray(o.gains) || o.gains.length !== EQ_BANDS.length) return null
  const gains = o.gains.map(clampDb)
  return gains.every((g) => g !== null) ? { preamp, gains: gains as number[] } : null
}

export function cleanSettings(v: unknown): EqSettings {
  const curve = cleanCurve(v)
  if (!curve) return defaultEq
  const o = v as Record<string, unknown>
  return {
    ...curve,
    enabled: o.enabled === true,
    preset: typeof o.preset === 'string' ? o.preset : null,
  }
}

/** The user's saved presets (`ui.eq_presets`); anything malformed is left out. */
export function cleanPresets(v: unknown): EqPreset[] {
  if (!Array.isArray(v)) return []
  const out: EqPreset[] = []
  for (const p of v) {
    const curve = cleanCurve(p)
    const name = (p as { name?: unknown } | null)?.name
    if (curve && typeof name === 'string' && name.trim() && !isBuiltIn(name)) {
      out.push({ name: name.trim().slice(0, 40), ...curve })
    }
  }
  return out
}

export type FilterKind = 'lowshelf' | 'peaking' | 'highshelf'

export const filterKind = (band: number): FilterKind =>
  band === 0 ? 'lowshelf' : band === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'

/** Normalised biquad coefficients [b0, b1, b2, a1, a2] (a0 = 1), per the Web Audio spec. */
export function coefficients(kind: FilterKind, f0: number, gainDb: number, fs: number): number[] {
  const A = 10 ** (gainDb / 40)
  const w0 = (2 * Math.PI * f0) / fs
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)
  let b: number[]
  let a: number[]
  if (kind === 'peaking') {
    const alpha = sin / (2 * EQ_Q)
    b = [1 + alpha * A, -2 * cos, 1 - alpha * A]
    a = [1 + alpha / A, -2 * cos, 1 - alpha / A]
  } else {
    const k = 2 * (sin / 2) * Math.SQRT2 * Math.sqrt(A) // 2·αS·√A with S = 1
    const s = kind === 'lowshelf' ? 1 : -1
    b = [
      A * (A + 1 - s * (A - 1) * cos + k),
      s * 2 * A * (A - 1 - s * (A + 1) * cos),
      A * (A + 1 - s * (A - 1) * cos - k),
    ]
    a = [A + 1 + s * (A - 1) * cos + k, -s * 2 * (A - 1 + s * (A + 1) * cos), A + 1 + s * (A - 1) * cos - k]
  }
  return [b[0] / a[0], b[1] / a[0], b[2] / a[0], a[1] / a[0], a[2] / a[0]]
}

/** Gain of the filter chain (without the preamp) at frequency f, in dB. */
export function responseDb(gains: number[], f: number, fs: number): number {
  const w = (2 * Math.PI * f) / fs
  let db = 0
  gains.forEach((g, i) => {
    if (g === 0) return
    const [b0, b1, b2, a1, a2] = coefficients(filterKind(i), EQ_BANDS[i], g, fs)
    // |H(e^jw)| with z^-1 = e^-jw
    const nr = b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w)
    const ni = -b1 * Math.sin(w) - b2 * Math.sin(2 * w)
    const dr = 1 + a1 * Math.cos(w) + a2 * Math.cos(2 * w)
    const di = -a1 * Math.sin(w) - a2 * Math.sin(2 * w)
    db += 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di))
  })
  return db
}

const PROBES = Array.from({ length: 241 }, (_, i) => 20 * 1000 ** (i / 240)) // 20 Hz to 20 kHz

/** The curve's highest point between 20 Hz and 20 kHz, in dB. */
export function peakDb(gains: number[], fs = 48000): number {
  return Math.max(...PROBES.concat(EQ_BANDS).map((f) => responseDb(gains, f, fs)))
}

/** The preamp to apply: the user's, lowered so the curve's peak never goes above 0 dB. */
export function autoPreamp(curve: EqCurve): number {
  return Math.min(curve.preamp, -peakDb(curve.gains)) + 0 // never -0
}

/** What the Player hands its engine: null means the equalizer is off. */
export function engineCurve(s: EqSettings): EqCurve | null {
  return s.enabled ? { preamp: autoPreamp(s), gains: [...s.gains] } : null
}
