import { describe, expect, it } from 'vitest'

import {
  ARTIST_FIELDS,
  fieldStyle,
  initials,
  orderedFields,
  pillColors,
  textLines,
  type FieldStyle,
  type GridDisplay,
  type GridField,
} from '@/features/browse/cover-grid'

type Item = { a?: string; b?: string; c?: string }
const FIELDS: GridField<Item>[] = (['a', 'b', 'c'] as const).map((id) => ({
  id,
  label: id,
  value: (x) => x[id] ?? null,
}))
const st = (change: Partial<FieldStyle> = {}): FieldStyle => ({
  place: 'text',
  corner: 'tl',
  bold: false,
  italic: false,
  font: 'm',
  ...change,
})
const shown = (styles: FieldStyle[]) => FIELDS.map((field, i) => ({ field, style: styles[i] }))
const values = (lines: ReturnType<typeof textLines>) => lines.map((l) => l.map((p) => p.value))

describe('textLines', () => {
  it('puts each text field on its own line unless it sits on the line before', () => {
    const lines = textLines(shown([st(), st(), st({ inline: true })]), { a: 'A', b: '2001', c: 'Label' })
    expect(values(lines)).toEqual([['A'], ['2001', 'Label']])
  })

  it('skips pills, hidden fields and empty values', () => {
    const lines = textLines(shown([st({ place: 'pill' }), st({ place: 'off' }), st()]), {
      a: 'A',
      b: 'B',
      c: 'C',
    })
    expect(values(lines)).toEqual([['C']])
    expect(values(textLines(shown([st(), st(), st({ inline: true })]), { a: 'A' }))).toEqual([['A']])
  })

  it('starts a line when an inline field has nothing before it', () => {
    expect(
      values(textLines(shown([st({ inline: true }), st({ inline: true }), st()]), { a: 'A', b: 'B' })),
    ).toEqual([['A', 'B']])
    expect(values(textLines(shown([st(), st(), st({ inline: true })]), { a: 'A', c: 'C' }))).toEqual([
      ['A'],
      ['C'],
    ])
  })
})

describe('pillColors', () => {
  it('uses the theme accent, a custom colour with readable text, or nothing', () => {
    expect(pillColors('accent')).toEqual({
      background: 'var(--krill-accent)',
      color: 'var(--krill-accent-fg)',
    })
    expect(pillColors('#FFE600')).toEqual({ background: '#FFE600', color: '#111111' })
    expect(pillColors('#7B2CFF')).toEqual({ background: '#7B2CFF', color: '#FFFFFF' })
    expect(pillColors(undefined)).toBeUndefined()
    expect(pillColors('red')).toBeUndefined()
  })
})

describe('initials', () => {
  it('takes up to two initials and skips leading punctuation', () => {
    expect(initials('The Band')).toBe('TB')
    expect(initials('Orchestra of Tones Live')).toBe('OO')
    expect(initials('"Weird" al')).toBe('WA')
    expect(initials('édith piaf')).toBe('ÉP')
    expect(initials('!!!')).toBe('?')
    expect(initials('')).toBe('?')
  })
})

describe('grid fields', () => {
  const d: GridDisplay = { size: 160, gap: 16, order: ['track_count', 'name'], fields: {} }
  it('orders by the saved order, new fields last', () => {
    expect(orderedFields(d, ARTIST_FIELDS).map((f) => f.id)).toEqual(['track_count', 'name', 'album_count'])
  })
  it('starts the lead field large and bold', () => {
    expect(fieldStyle(d, 'name', true)).toMatchObject({ place: 'off', bold: true, font: 'l' })
    expect(fieldStyle(d, 'album_count')).toMatchObject({ bold: false, font: 'm' })
  })
})
