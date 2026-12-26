import { describe, expect, it } from 'vitest'

import { byFileName, fileNumber, newNumbers, textPart } from '@/features/plans/plan-dialogs'

type T = Parameters<typeof byFileName>[0][number]
const t = (id: number, file_name: string, disc_no: number | null = 1, track_no: number | null = null) =>
  ({ id, file_name, disc_no, track_no }) as T

describe('renumber from file names', () => {
  it('reads the number a file name starts with', () => {
    expect(fileNumber('1 the song.mp3')).toBe(1)
    expect(fileNumber('03. Third.flac')).toBe(3)
    expect(fileNumber('1-07 - Seventh.flac')).toBe(7)
    expect(fileNumber('01-Intro.mp3')).toBe(1)
    expect(fileNumber('Intro.mp3')).toBeNull()
  })

  it('orders by disc, then file number (none last), and numbers each disc from 1', () => {
    const rows = byFileName([t(1, '10 ten.mp3'), t(2, '2 two.mp3'), t(3, 'bonus.mp3'), t(4, '1 one.mp3', 2)])
    expect(rows.map((r) => r.id)).toEqual([2, 1, 3, 4])
    expect(newNumbers(rows)).toEqual([1, 2, 3, 1])
  })
})

describe('textPart', () => {
  const op = { op: 'text', field: 'title', delimiter: ' - ', instance: 1, case_sensitive: true } as const
  it('matches the server: before/after, from the end, missing delimiter unchanged', () => {
    expect(textPart('A - B - C', { ...op, mode: 'after' })).toBe('B - C')
    expect(textPart('A - B - C', { ...op, mode: 'before', instance: -1 })).toBe('A - B')
    expect(textPart('no dash', { ...op, mode: 'after' })).toBe('no dash')
    expect(
      textPart('Live AT Wembley', { ...op, mode: 'before', delimiter: ' at ', case_sensitive: false }),
    ).toBe('Live')
  })
})
