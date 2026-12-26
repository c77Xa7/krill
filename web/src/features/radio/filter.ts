import type { FilterGroup, FilterRule } from '@/features/library/api'
import { cleanGroup, isGroup, type FilterField } from '@/features/tracks/filter-builder'

/** What a filter field reads from an item; a list (genres) matches when one of its values does. */
type Value = string | number | boolean | null | undefined | string[]
export type ListField<T> = FilterField & { value: (item: T) => Value }

const DAY = 86_400_000

function ruleOk(r: FilterRule, kind: FilterField['kind'], v: Value): boolean {
  if (kind === 'bool') return !!v === r.value
  const blank = v == null || v === '' || (Array.isArray(v) && !v.length)
  if (r.op === 'empty' || r.op === 'not_empty') return blank === (r.op === 'empty')
  if (kind === 'text') {
    const have = (Array.isArray(v) ? v : [String(v ?? '')]).map((x) => x.toLowerCase())
    const want = (r.values ?? [r.value]).map((x) => String(x ?? '').toLowerCase())
    if (r.op === 'contains') return have.some((x) => x.includes(want[0]))
    if (r.op === 'starts_with') return have.some((x) => x.startsWith(want[0]))
    const hit = have.some((x) => want.includes(x))
    return r.op === 'neq' || r.op === 'not_in' ? !hit : hit
  }
  if (blank) return r.op === 'neq'
  const num = (x: unknown) => (kind === 'date' ? Date.parse(String(x)) : Number(x))
  const n = num(v)
  if (r.op === 'last_days') return n >= Date.now() - Number(r.value) * DAY
  if (r.op === 'between') return n >= num(r.values?.[0]) && n <= num(r.values?.[1])
  const x = num(r.value)
  if (r.op === 'eq') return n === x
  if (r.op === 'neq') return n !== x
  if (r.op === 'gt') return n > x
  if (r.op === 'gte') return n >= x
  if (r.op === 'lt') return n < x
  return n <= x
}

/** Whether an item passes the filter rules, by the server's own meaning of them (query.py): for
 * lists the browser already has whole. */
export function passes<T>(group: FilterGroup, fields: ListField<T>[], item: T): boolean {
  const g = cleanGroup(group)
  if (!g) return true
  const ok = (x: FilterRule | FilterGroup): boolean => {
    if (isGroup(x)) return (x.rules ?? [])[x.op === 'or' ? 'some' : 'every'](ok)
    const f = fields.find((y) => y.id === x.field)
    return !f || ruleOk(x, f.kind, f.value(item))
  }
  return ok(g)
}
