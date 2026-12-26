import { describe, expect, it } from 'vitest'

import {
  columnGroup,
  compareRaw,
  localValues,
  matches,
  withColumnFilters,
} from '@/features/tracks/column-filter'

describe('column filters', () => {
  it('build server rules: kept values, dropped values, blanks and days', () => {
    expect(columnGroup('genre', { values: ['Rock'], exclude: false, blanks: false })).toEqual({
      op: 'or',
      rules: [{ field: 'genre', op: 'in', values: ['Rock'], value: null }],
    })
    // Dropping values keeps blanks only when ticked.
    expect(columnGroup('year', { values: [1999], exclude: true, blanks: true })).toEqual({
      op: 'or',
      rules: [
        {
          op: 'and',
          rules: [
            { field: 'year', op: 'not_in', values: [1999], value: null },
            { field: 'year', op: 'not_empty', value: null, values: null },
          ],
        },
        { field: 'year', op: 'empty', value: null, values: null },
      ],
    })
    expect(columnGroup('loved', { values: [true], exclude: true, blanks: true })).toEqual({
      op: 'and',
      rules: [{ field: 'loved', op: 'eq', value: false, values: null }],
    })
    expect(columnGroup('added', { days: 7 }).rules).toEqual([
      { field: 'added', op: 'last_days', value: 7, values: null },
    ])
    const base = { op: 'and' as const, rules: [] }
    const both = withColumnFilters(base, { genre: { days: 1 }, year: { days: 2 } }, 'genre')
    expect(both?.rules).toHaveLength(2)
    expect(withColumnFilters(null, {})).toBeNull()
  })

  it('filter, count and sort values in the browser', () => {
    expect(matches('rock', { values: ['Rock'], exclude: false, blanks: false })).toBe(true)
    expect(matches(null, { values: ['Rock'], exclude: false, blanks: false })).toBe(false)
    expect(matches('', { values: [], exclude: true, blanks: true })).toBe(true)
    expect(matches('Pop', { values: ['rock'], exclude: true, blanks: false })).toBe(true)
    expect(matches(new Date().toISOString(), { days: 1 })).toBe(true)
    expect(localValues(['b', 'B', null, 'a', ''], '')).toEqual({
      values: [
        { value: null, count: 2 },
        { value: 'a', count: 1 },
        { value: 'b', count: 2 },
      ],
      more: false,
    })
    expect(localValues([10, 2, 10], '1').values).toEqual([{ value: 10, count: 2 }])
    expect([3, null, 1].sort(compareRaw)).toEqual([null, 1, 3])
  })
})
