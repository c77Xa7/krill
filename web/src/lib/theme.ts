import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { useSyncExternalStore } from 'react'

import { createStoredValue } from './store'

export type Mode = 'dark' | 'light' | 'system'
export type ResolvedMode = 'dark' | 'light'

/** `lively`: the website's look, in index.css under [data-look]. */
export type Look = 'classic' | 'lively'

export interface ThemePrefs {
  mode: Mode
  /** Not there: classic. */
  look?: Look
  accents: Record<ResolvedMode, string>
  /** Lively's blocks, LIVELY_COLORS in the order of --block-1 to --block-5 in index.css. Not there:
   * the website's. */
  blocks?: string[]
  /** Lively only: the main panel (albums, tracks and so on) in a colour too. */
  mainColor?: boolean
  /** The accents Classic had, for going back to it from Lively, which brings its own. */
  classic?: Record<ResolvedMode, string>
}

export const DEFAULT_THEME: ThemePrefs = {
  mode: 'dark',
  accents: { dark: '#0266FC', light: '#FF2E88' },
}

// Cached per device so the first paint has the right colours; the server copy (user setting
// ui.theme) wins once signed in, so the choice follows the user (features/shell/theme-sync.ts).
export const themeStore = createStoredValue<ThemePrefs>('krill.theme', DEFAULT_THEME)

/** Accent presets (DESIGN.md 1.3). `modes` limits a preset to one mode. */
export const PRESETS: { name: string; hex: string; modes?: ResolvedMode[] }[] = [
  { name: 'Electric Blue', hex: '#0266FC' },
  { name: 'Hot Pink', hex: '#FF2E88' },
  { name: 'Acid Lime', hex: '#C6FF00' },
  { name: 'Signal Orange', hex: '#FF5F1F' },
  { name: 'Cyber Yellow', hex: '#FFE600' },
  { name: 'Ultra Violet', hex: '#7B2CFF' },
  { name: 'Mint', hex: '#00E5A0' },
  { name: 'Alarm Red', hex: '#FF3B30' },
  { name: 'Ink', hex: '#111111', modes: ['light'] },
  { name: 'Chalk', hex: '#F5F5F0', modes: ['dark'] },
]

/** Lively's blocks of colour: black text is readable on each. */
export const LIVELY_COLORS = ['#00E5A0', '#FF5F1F', '#FFE600', '#C6FF00', '#FF2E88']
/** Accents Lively picks from, those that stand out on the mode's panels. */
const LIVELY_ACCENTS: Record<ResolvedMode, string[]> = {
  dark: ['#0266FC', ...LIVELY_COLORS],
  light: ['#0266FC', '#7B2CFF', '#FF2E88', '#FF5F1F'],
}

/** Lively in new colours: each block and accent another than now, and accents that no block has but
 * the header's, which lies next to none of them. */
export function shuffled(prefs: ThemePrefs): ThemePrefs {
  const now = prefs.blocks ?? LIVELY_COLORS
  let blocks = now
  while (blocks.some((c, i) => c === now[i]))
    blocks = LIVELY_COLORS.map((hex) => ({ hex, at: Math.random() }))
      .sort((a, b) => a.at - b.at)
      .map((c) => c.hex)
  const accent = (mode: ResolvedMode) => {
    const free = LIVELY_ACCENTS[mode]
      .filter((c) => c === blocks[3] || !blocks.includes(c))
      .filter((c) => c !== prefs.accents[mode])
    return free[Math.floor(Math.random() * free.length)]
  }
  return {
    ...prefs,
    look: 'lively',
    blocks,
    accents: { dark: accent('dark'), light: accent('light') },
    classic: prefs.look === 'lively' ? prefs.classic : prefs.accents,
  }
}

/** Classic, in the accents it had. */
export function classic({ mode, accents, classic, mainColor }: ThemePrefs): ThemePrefs {
  return { mode, accents: classic ?? accents, ...(mainColor && { mainColor }) }
}

/** Panel colour per mode: what the accent sits on. */
export const SURFACE: Record<ResolvedMode, string> = { dark: '#1F2B2D', light: '#E0DEDA' }

export const isHex = (v: string) => /^#[0-9a-f]{6}$/i.test(v)

/** A warning when an accent is hard to see on the mode's panels (under 3:1, WCAG 1.4.11). */
export function accentWarning(hex: string, mode: ResolvedMode): string | null {
  if (!isHex(hex)) return 'Enter a colour as #RRGGBB.'
  const ratio = contrastRatio(hex, SURFACE[mode])
  return ratio < 3
    ? `Low contrast on ${mode} panels (${ratio.toFixed(1)}:1). Active items and focus rings may be hard to see.`
    : null
}

function parseAccents(a: Partial<ThemePrefs['accents']> | undefined): ThemePrefs['accents'] | null {
  if (!a || !isHex(a.dark ?? '') || !isHex(a.light ?? '')) return null
  return { dark: a.dark as string, light: a.light as string }
}

/** Accept a stored value only if it has the right shape. */
export function parseTheme(v: unknown): ThemePrefs | null {
  if (!v || typeof v !== 'object') return null
  const t = v as Partial<ThemePrefs>
  const modeOk = t.mode === 'dark' || t.mode === 'light' || t.mode === 'system'
  const accents = parseAccents(t.accents)
  if (!modeOk || !accents) return null
  const before = parseAccents(t.classic)
  const blocks = t.blocks
  const blocksOk = Array.isArray(blocks) && [...blocks].sort().join() === [...LIVELY_COLORS].sort().join()
  return {
    mode: t.mode as Mode,
    ...(t.look === 'lively' && {
      look: t.look,
      ...(blocksOk && { blocks }),
      ...(before && { classic: before }),
    }),
    ...(t.mainColor === true && { mainColor: true }),
    accents,
  }
}

function channel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) throw new Error(`Not a hex colour: ${hex}`)
  const n = parseInt(m[1], 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Text colour on the accent: near-black or white, whichever contrasts more (DESIGN.md 1.3). */
export function accentForeground(accent: string): '#111111' | '#FFFFFF' {
  return contrastRatio(accent, '#111111') >= contrastRatio(accent, '#FFFFFF') ? '#111111' : '#FFFFFF'
}

export interface Hsl {
  /** 0 to 360 */
  h: number
  /** Percent, as l. */
  s: number
  l: number
}

export function hexToHsl(hex: string): Hsl {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  const l = max - d / 2
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return {
    h: Math.round(h * 60),
    s: Math.round(d ? (d / (1 - Math.abs(2 * l - 1))) * 100 : 0),
    l: Math.round(l * 100),
  }
}

export function hslToHex({ h, s, l }: Hsl): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase()
}

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

export function resolveMode(mode: Mode): ResolvedMode {
  if (mode !== 'system') return mode
  return darkQuery().matches ? 'dark' : 'light'
}

export function applyTheme(prefs: ThemePrefs = themeStore.get()) {
  const resolved = resolveMode(prefs.mode)
  const root = document.documentElement
  const lively = prefs.look === 'lively'
  root.classList.toggle('dark', resolved === 'dark')
  root.dataset.look = lively ? 'lively' : 'classic'
  LIVELY_COLORS.forEach((_, i) =>
    root.style.setProperty(`--block-${i + 1}`, (lively && prefs.blocks?.[i]) || null),
  )
  root.toggleAttribute('data-main-color', lively && !!prefs.mainColor)
  const accent = prefs.accents[resolved]
  root.style.setProperty('--krill-accent', accent)
  root.style.setProperty('--krill-accent-fg', accentForeground(accent))
  // Android app: status and navigation bar icons readable on Krill's colours, not the phone's
  // (Lively has a block of colour up there, which takes black).
  if (Capacitor.isNativePlatform())
    void SystemBars.setStyle({
      style: !lively && resolved === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
    }).catch(() => undefined)
}

export function startTheme() {
  applyTheme()
  themeStore.subscribe(() => applyTheme())
  darkQuery().addEventListener('change', () => applyTheme())
}

function subscribeSystem(cb: () => void) {
  const q = darkQuery()
  q.addEventListener('change', cb)
  return () => q.removeEventListener('change', cb)
}

export function useTheme() {
  const prefs = themeStore.use()
  const systemDark = useSyncExternalStore(
    subscribeSystem,
    () => darkQuery().matches,
    () => true,
  )
  const resolvedMode: ResolvedMode = prefs.mode === 'system' ? (systemDark ? 'dark' : 'light') : prefs.mode
  return {
    ...prefs,
    resolvedMode,
    setMode: (mode: Mode) => themeStore.set({ ...prefs, mode }),
    /** Lively gets new colours each time. */
    setLook: (look: Look) => themeStore.set(look === 'lively' ? shuffled(prefs) : classic(prefs)),
    setMainColor: (on: boolean) => themeStore.set({ ...prefs, mainColor: on }),
    setAccent: (m: ResolvedMode, hex: string) =>
      themeStore.set({ ...prefs, accents: { ...prefs.accents, [m]: hex.toUpperCase() } }),
  }
}
