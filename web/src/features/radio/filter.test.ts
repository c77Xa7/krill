import { expect, it } from 'vitest'

import type { FilterGroup, FilterRule } from '@/features/library/api'
import { passes, type ListField } from './filter'

type Item = { name: string; genres: string[]; bitrate: number | null; added: string; on: boolean }
const FIELDS: ListField<Item>[] = [
  { id: 'name', label: 'Name', kind: 'text', value: (x) => x.name },
  { id: 'genre', label: 'Genre', kind: 'text', value: (x) => x.genres },
  { id: 'bitrate', label: 'Bitrate', kind: 'number', value: (x) => x.bitrate },
  { id: 'added', label: 'Added', kind: 'date', value: (x) => x.added },
  { id: 'on', label: 'On air', kind: 'bool', value: (x) => x.on },
]
const item: Item = {
  name: 'NTS',
  genres: ['House', 'Dub'],
  bitrate: 128,
  added: '2026-03-02T10:00:00Z',
  on: true,
}
const rule = (field: string, op: FilterRule['op'], value?: unknown, x = item) =>
  passes({ op: 'and', rules: [{ field, op, value } as FilterRule] }, FIELDS, x)

it('reads rules as the server does', () => {
  expect(rule('name', 'contains', 'nt')).toBe(true)
  expect(rule('genre', 'eq', 'dub')).toBe(true)
  expect(rule('genre', 'neq', 'dub')).toBe(false)
  expect(rule('genre', 'empty', null, { ...item, genres: [] })).toBe(true)
  expect(rule('bitrate', 'gte', 128)).toBe(true)
  expect(rule('bitrate', 'lt', 200, { ...item, bitrate: null })).toBe(false)
  expect(rule('added', 'gte', '2026-03-02')).toBe(true)
  expect(rule('added', 'lt', '2026-03-02')).toBe(false)
  expect(rule('on', 'eq', false)).toBe(false)
  // Half-written rules are left out.
  expect(rule('name', 'contains', '')).toBe(true)
})

it('matches any or all rules, in groups', () => {
  const g = (op: 'and' | 'or'): FilterGroup => ({
    op,
    rules: [
      { field: 'name', op: 'eq', value: 'nts' },
      { op: 'or', rules: [{ field: 'genre', op: 'in', values: ['techno', 'jazz'] }] },
    ],
  })
  expect(passes(g('or'), FIELDS, item)).toBe(true)
  expect(passes(g('and'), FIELDS, item)).toBe(false)
})
