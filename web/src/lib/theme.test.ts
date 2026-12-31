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

describe('Lively colours', () => {
  it('change on every press, and the accents of both styles stay', async () => {
    const { LIVELY_COLORS, classic, contrastRatio, parseTheme, shuffled } = await import('./theme')
    const start = { mode: 'dark' as const, accents: { dark: '#123456', light: '#654321' } }
    let theme = shuffled({ ...start, livelyAccents: { dark: '#7B2CFF' } })
    for (let i = 0; i < 200; i++) {
      const next = shuffled(theme)
      next.blocks?.forEach((c, i) => expect(c).not.toBe(theme.blocks?.[i]))
      expect(next.accents).toEqual(start.accents)
      expect(next.livelyAccents).toEqual({ dark: '#7B2CFF' })
      expect(parseTheme(JSON.parse(JSON.stringify(next)))).toEqual(next)
      theme = next
    }
    expect(classic(theme)).toEqual({ ...start, livelyAccents: { dark: '#7B2CFF' } })
    // The main panel's colour stays chosen, for the next time.
    const mainColor = shuffled({ ...start, mainColor: true })
    expect(parseTheme(classic(mainColor))).toEqual({ ...start, mainColor: true })
    // The text colours of the blocks (index.css) are readable on all of them.
    for (const block of LIVELY_COLORS)
      for (const text of ['#0F0F10', '#1A1A1C', '#3D0000', '#03280E'])
        expect(contrastRatio(block, text)).toBeGreaterThan(4.5)
  })

  it('have black as their accent until another is picked', async () => {
    const { LIVELY_BLACK, accentOf, applyTheme, parseTheme } = await import('./theme')
    const css = (name: string) => document.documentElement.style.getPropertyValue(name)
    const accents = { dark: '#123456', light: '#654321' }
    // Saved by 0.7.3 or older: random accents, and Classic's beside them.
    const old = parseTheme({
      mode: 'light',
      look: 'lively',
      accents: { dark: '#00E5A0', light: '#FF2E88' },
      classic: accents,
    })
    expect(old).toEqual({ mode: 'light', look: 'lively', accents })
    if (!old) return
    expect(accentOf(old, 'light')).toBe(LIVELY_BLACK)
    applyTheme(old)
    expect(css('--krill-accent')).toBe(LIVELY_BLACK)
    expect(css('--block-accent')).toBe('')
    applyTheme({ ...old, mode: 'dark' }) // black is not seen on dark panels
    expect(css('--krill-accent')).toBe('#C6FF00')
    applyTheme({ ...old, livelyAccents: { light: '#7B2CFF' } })
    expect(css('--krill-accent')).toBe('#7B2CFF')
    expect(css('--block-accent')).toBe('#7B2CFF')
    expect(css('--block-accent-fg')).toBe('#FFFFFF')
    applyTheme({ ...old, look: 'classic' })
    expect(css('--krill-accent')).toBe('#654321')
    expect(css('--block-accent')).toBe('')
  })

  it('takes no other blocks than its own', async () => {
    const { parseTheme } = await import('./theme')
    const theme = { mode: 'dark', look: 'lively', accents: { dark: '#C6FF00', light: '#FF2E88' } }
    expect(parseTheme({ ...theme, blocks: ['red', 'red', 'red', 'red', 'red'] })).toEqual(theme)
  })
})
