import { describe, expect, it } from 'vitest'

import { formatDuration, plural } from './format'

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(null)).toBe('–')
    expect(formatDuration(5.4)).toBe('0:05')
    expect(formatDuration(185)).toBe('3:05')
    expect(formatDuration(3725)).toBe('1:02:05')
  })
  it('pluralises', () => {
    expect(plural(1, 'track')).toBe('1 track')
    expect(plural(1200, 'track')).toBe('1,200 tracks')
  })
})
