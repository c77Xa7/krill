import { accentForeground, contrastRatio } from './theme'

describe('accentForeground', () => {
  it.each([
    ['#0266FC', '#FFFFFF'], // Electric Blue
    ['#FF2E88', '#111111'], // Hot Pink
    ['#C6FF00', '#111111'], // Acid Lime
    ['#7B2CFF', '#FFFFFF'], // Ultra Violet
    ['#111111', '#FFFFFF'], // Ink
    ['#F5F5F0', '#111111'], // Chalk
  ])('%s gets %s', (accent, fg) => {
    expect(accentForeground(accent)).toBe(fg)
  })

  it('computes WCAG contrast', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 0)
  })
})

describe('hexToHsl', () => {
  it('goes there and back', async () => {
    const { PRESETS, hexToHsl, hslToHex } = await import('./theme')
    expect(hexToHsl('#FF0000')).toEqual({ h: 0, s: 100, l: 50 })
    expect(hexToHsl('#808080')).toEqual({ h: 0, s: 0, l: 50 })
    for (const { hex } of PRESETS) {
      const again = hexToHsl(hslToHex(hexToHsl(hex)))
      expect(Math.abs(again.h - hexToHsl(hex).h) % 359).toBeLessThanOrEqual(2)
    }
    expect(hslToHex({ h: 120, s: 100, l: 50 })).toBe('#00FF00')
  })
})

describe('accentWarning', () => {
  it('warns for low contrast and bad input only', async () => {
    const { accentWarning, parseTheme } = await import('./theme')
    expect(accentWarning('#2B383B', 'dark')).toMatch(/Low contrast/)
    expect(accentWarning('#C6FF00', 'dark')).toBeNull()
    expect(accentWarning('#12', 'light')).toMatch(/#RRGGBB/)
    expect(parseTheme({ mode: 'dark', accents: { dark: '#000000', light: 'nope' } })).toBeNull()
    expect(parseTheme({ mode: 'light', accents: { dark: '#000000', light: '#FFFFFF' } })?.mode).toBe('light')
  })
})

describe('look', () => {
  it('keeps Lively, and takes anything else as Classic', async () => {
    const { parseTheme } = await import('./theme')
    const theme = { mode: 'dark', accents: { dark: '#C6FF00', light: '#FF2E88' } }
    expect(parseTheme({ ...theme, look: 'lively' })?.look).toBe('lively')
    expect(parseTheme({ ...theme, look: 'loud' })).toEqual(theme)
    expect(parseTheme(theme)).toEqual(theme)
  })
})
