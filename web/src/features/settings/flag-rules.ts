import type { FilterGroup, FilterRule } from '@/features/library/api'
import type { CustomRule } from '@/features/library/flags'
import { starsText } from '@/features/library/format'
import { NAMES } from '@/features/tidy/api'
import { FIELDS, OPS, isGroup, isRating, kindOf } from '@/features/tracks/filter-builder'

const ALIASES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(NAMES).map(([key, name]) => [name.toLowerCase(), key])),
  year: 'date',
  track: 'tracknumber',
  disc: 'discnumber',
}

/** The tag a person means by what they typed ("Album artist", "year"), or null when no tag can be
 * called that (the server's own rule for field names). */
export function tagKey(typed: string): string | null {
  const t = typed.trim().toLowerCase().replace(/\s+/g, ' ')
  const key = ALIASES[t] ?? t
  return /^[a-z0-9][a-z0-9_. -]{0,63}$/.test(key) ? key : null
}

const label = (field: string) => FIELDS.find((f) => f.id === field)?.label ?? field.replace(/^tag:/, '')

function ruleText(r: FilterRule | FilterGroup): string {
  if (isGroup(r)) return `(${groupText(r)})`
  const op = OPS[kindOf(r.field)].find((o) => o.op === r.op)?.label ?? r.op
  if (r.op === 'empty' || r.op === 'not_empty') return `${label(r.field)} ${op}`
  if (kindOf(r.field) === 'bool') return `${label(r.field)} is ${r.value ? 'yes' : 'no'}`
  if (isRating(r.field) && typeof r.value === 'number') return `${label(r.field)} ${op} ${starsText(r.value)}`
  const value = r.op === 'between' ? r.values?.join(' and ') : (r.values?.join(', ') ?? String(r.value))
  return `${label(r.field)} ${op} ${value}`
}
const groupText = (g: FilterGroup): string =>
  (g.rules ?? []).map(ruleText).join(g.op === 'or' ? ' or ' : ' and ')

/** A name for a rule that was not given one. */
export function describeRule(r: Pick<CustomRule, 'when' | 'filter' | 'field'>): string {
  if (r.when === 'differs') return `Tracks with a different ${label(r.field ?? '').toLowerCase()}`
  return `${r.when === 'any' ? 'A track where' : 'Every track:'} ${r.filter ? groupText(r.filter) : ''}`
}
