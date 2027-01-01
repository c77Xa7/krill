import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import type { FilterGroup, FilterRule } from '@/features/library/api'
import { starsText } from '@/features/library/format'
import { VIRTUAL, useVirtualTags, virtualId, virtualLabel } from '@/features/tracks/virtual-tags'
import { cn } from '@/lib/utils'

type Kind = 'text' | 'number' | 'date' | 'bool'
type Op = FilterRule['op']

export type FilterField = { id: string; label: string; kind: Kind }

export const FIELDS: FilterField[] = [
  { id: 'title', label: 'Title', kind: 'text' },
  { id: 'artist', label: 'Artist', kind: 'text' },
  { id: 'album', label: 'Album', kind: 'text' },
  { id: 'album_artist', label: 'Album artist', kind: 'text' },
  { id: 'genre', label: 'Genre', kind: 'text' },
  { id: 'tag:label', label: 'Label', kind: 'text' },
  { id: 'tag:composer', label: 'Composer', kind: 'text' },
  { id: 'tag:comment', label: 'Comment', kind: 'text' },
  { id: 'year', label: 'Year', kind: 'number' },
  { id: 'rating', label: 'Track rating', kind: 'number' },
  { id: 'album_rating', label: 'Album rating', kind: 'number' },
  { id: 'loved', label: 'Loved', kind: 'bool' },
  { id: 'play_count', label: 'Plays', kind: 'number' },
  { id: 'last_played', label: 'Last played', kind: 'date' },
  { id: 'added', label: 'Added', kind: 'date' },
  { id: 'duration', label: 'Length (seconds)', kind: 'number' },
  { id: 'format', label: 'Format', kind: 'text' },
  { id: 'codec', label: 'Codec', kind: 'text' },
  { id: 'bitrate', label: 'Bitrate (bps)', kind: 'number' },
  { id: 'sample_rate', label: 'Sample rate', kind: 'number' },
  { id: 'bit_depth', label: 'Bit depth', kind: 'number' },
  { id: 'track_no', label: 'Track number', kind: 'number' },
  { id: 'disc_no', label: 'Disc number', kind: 'number' },
  { id: 'compilation', label: 'Compilation', kind: 'bool' },
  { id: 'has_art', label: 'Has embedded art', kind: 'bool' },
  { id: 'has_lyrics', label: 'Has lyrics', kind: 'bool' },
  { id: 'file_size', label: 'File size (bytes)', kind: 'number' },
  { id: 'path', label: 'File path', kind: 'text' },
]
const TAG = 'tag:'

export const OPS: Record<Kind, { op: Op; label: string }[]> = {
  text: [
    { op: 'contains', label: 'contains' },
    { op: 'eq', label: 'is' },
    { op: 'neq', label: 'is not' },
    { op: 'starts_with', label: 'starts with' },
    { op: 'in', label: 'is one of' },
    { op: 'not_in', label: 'is none of' },
    { op: 'empty', label: 'is empty' },
    { op: 'not_empty', label: 'is not empty' },
  ],
  number: [
    { op: 'eq', label: '=' },
    { op: 'neq', label: '≠' },
    { op: 'gt', label: '>' },
    { op: 'gte', label: '≥' },
    { op: 'lt', label: '<' },
    { op: 'lte', label: '≤' },
    { op: 'between', label: 'between' },
    { op: 'empty', label: 'is empty' },
    { op: 'not_empty', label: 'is not empty' },
  ],
  date: [
    { op: 'last_days', label: 'in the last (days)' },
    { op: 'gte', label: 'on or after' },
    { op: 'lt', label: 'before' },
    { op: 'between', label: 'between' },
    { op: 'empty', label: 'never / empty' },
    { op: 'not_empty', label: 'is set' },
  ],
  bool: [{ op: 'eq', label: 'is' }],
}

/** Ratings are 0 to 100 on the server and stars here. */
export const isRating = (field: string) => field === 'rating' || field === 'album_rating'
const RATING_OPS: { op: Op; label: string }[] = [
  { op: 'gte', label: 'at least' },
  { op: 'eq', label: 'exactly' },
  { op: 'lte', label: 'at most' },
  { op: 'empty', label: 'not rated' },
  { op: 'not_empty', label: 'rated' },
]
const STARS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]
const opsOf = (field: string, fields: FilterField[]) =>
  isRating(field) ? RATING_OPS : OPS[kindOf(field, fields)]

export const kindOf = (field: string, fields = FIELDS): Kind =>
  field.startsWith(TAG) ? 'text' : (fields.find((f) => f.id === field)?.kind ?? 'text')

export const isGroup = (x: FilterRule | FilterGroup): x is FilterGroup => 'rules' in x
const filled = (v: unknown) => v !== undefined && v !== null && v !== ''

/** A rule is complete when the server can run it; incomplete rules are left out. */
const PHONE_HALF = 'max-lg:min-w-0 max-lg:grow max-lg:basis-[40%]'
const PHONE_FILL = 'max-lg:w-0 max-lg:min-w-0 max-lg:grow max-lg:basis-[60%]'

export function cleanGroup(g: FilterGroup): FilterGroup | null {
  const rules = (g.rules ?? [])
    .map((r) => (isGroup(r) ? cleanGroup(r) : r))
    .filter((r): r is FilterRule | FilterGroup => {
      if (!r) return false
      if (isGroup(r)) return true
      if (r.field === TAG || !r.field) return false
      if (r.op === 'empty' || r.op === 'not_empty') return true
      if (r.op === 'between') return r.values?.length === 2 && r.values.every(filled)
      if (r.op === 'in' || r.op === 'not_in') return !!r.values?.length
      return filled(r.value)
    })
  return rules.length ? { op: g.op, rules } : null
}

/** `g` and any of `fields` containing `q`: a page's local search as filter rules. */
export function withText(g: FilterGroup | null, q: string, fields: string[]): FilterGroup | null {
  if (!q) return g
  const text: FilterGroup = { op: 'or', rules: fields.map((field) => ({ field, op: 'contains', value: q })) }
  return { op: 'and', rules: g ? [g, text] : [text] }
}

export function countRules(g: FilterGroup | null | undefined): number {
  return (g?.rules ?? []).reduce((n, r) => n + (isGroup(r) ? countRules(r) : 1), 0)
}

export const emptyRule = (field = 'artist'): FilterRule => ({ field, op: 'contains', value: '' })

export function FilterBuilder({
  group,
  onChange,
  fields = FIELDS,
  depth = 0,
  onRemove,
}: {
  group: FilterGroup
  onChange: (g: FilterGroup) => void
  /** What can be filtered: tracks' fields and any tag, or another list's own fields (text first). */
  fields?: FilterField[]
  depth?: number
  onRemove?: () => void
}) {
  const rules = group.rules ?? []
  const blank = () => emptyRule(fields === FIELDS ? undefined : fields[0].id)
  const setAt = (i: number, r: FilterRule | FilterGroup) =>
    onChange({ ...group, rules: rules.map((x, j) => (j === i ? r : x)) })
  const removeAt = (i: number) => onChange({ ...group, rules: rules.filter((_, j) => j !== i) })

  return (
    <fieldset
      className={cn(
        'flex flex-col gap-2',
        depth > 0 && 'rounded-lg border-2 border-outline bg-surface-raised/50 p-3',
      )}
    >
      <legend className="sr-only">{depth ? 'Rule group' : 'Filter'}</legend>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span>Match</span>
        <Select
          aria-label="Match all or any rules"
          value={group.op}
          onChange={(e) => onChange({ ...group, op: e.target.value as 'and' | 'or' })}
        >
          <option value="and">all</option>
          <option value="or">any</option>
        </Select>
        <span>of these rules</span>
        {onRemove && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove group"
            className="ml-auto"
            onClick={onRemove}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        )}
      </div>
      {rules.map((r, i) =>
        isGroup(r) ? (
          <FilterBuilder
            key={i}
            group={r}
            fields={fields}
            depth={depth + 1}
            onChange={(g) => setAt(i, g)}
            onRemove={() => removeAt(i)}
          />
        ) : (
          <RuleRow
            key={i}
            rule={r}
            fields={fields}
            onChange={(x) => setAt(i, x)}
            onRemove={() => removeAt(i)}
          />
        ),
      )}
      <div className="button-row">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange({ ...group, rules: [...rules, blank()] })}
        >
          <Plus aria-hidden="true" /> Rule
        </Button>
        {depth < 2 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...group, rules: [...rules, { op: 'or', rules: [blank()] }] })}
          >
            <Plus aria-hidden="true" /> Group
          </Button>
        )}
      </div>
    </fieldset>
  )
}

function RuleRow({
  rule,
  fields,
  onChange,
  onRemove,
}: {
  rule: FilterRule
  fields: FilterField[]
  onChange: (r: FilterRule) => void
  onRemove: () => void
}) {
  // A tag field not in FIELDS (Label, Composer and Comment are) is typed in by name.
  const isTag = rule.field.startsWith(TAG) && !fields.some((f) => f.id === rule.field)
  // The user's virtual tags, and one this rule names that they have removed since.
  const mine = useVirtualTags().map(virtualId)
  const virtual = fields !== FIELDS ? [] : mine
  if (rule.field.startsWith(VIRTUAL) && !mine.includes(rule.field)) virtual.push(rule.field)
  const kind = kindOf(rule.field, fields)
  const rating = isRating(rule.field)
  // A condition kept from before ratings were stars (between, above…) still shows.
  const own = opsOf(rule.field, fields)
  const ops = own.some((o) => o.op === rule.op) ? own : [...own, ...OPS[kind].filter((o) => o.op === rule.op)]
  const num = (v: string) => (v === '' ? '' : Number(v))
  const inputType =
    kind === 'number' || rule.op === 'last_days' ? 'number' : kind === 'date' ? 'date' : 'text'
  const values = rule.values ?? ['', '']

  function setField(field: string) {
    const k = kindOf(field, fields)
    const next = opsOf(field, fields)
    const keepOp = next.some((o) => o.op === rule.op)
    const value = k === 'bool' ? true : isRating(field) ? 80 : ''
    onChange({ field, op: keepOp ? rule.op : next[0].op, value, values: null })
  }

  return (
    // Phones: Field and Condition share the first line, the value fills the next (full width).
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label="Field"
        value={isTag ? TAG : rule.field}
        onChange={(e) => setField(e.target.value)}
        className={PHONE_HALF}
      >
        {fields.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
        {virtual.map((id) => (
          <option key={id} value={id}>
            {virtualLabel(id)}
          </option>
        ))}
        {fields === FIELDS && <option value={TAG}>Other tag…</option>}
      </Select>
      {isTag && (
        <Input
          aria-label="Tag name"
          placeholder="tag name, e.g. mood"
          value={rule.field.slice(TAG.length)}
          onChange={(e) => onChange({ ...rule, field: TAG + e.target.value.trim().toLowerCase() })}
          className={cn('w-40 font-mono', PHONE_FILL)}
        />
      )}
      {kind !== 'bool' && (
        <Select
          aria-label="Condition"
          className={PHONE_HALF}
          value={rule.op}
          onChange={(e) =>
            onChange({
              ...rule,
              op: e.target.value as Op,
              value: rating ? rule.value || 80 : '',
              values: null,
            })
          }
        >
          {ops.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </Select>
      )}
      {kind === 'bool' ? (
        <Select
          aria-label="Value"
          className={PHONE_FILL}
          value={String(rule.value ?? true)}
          onChange={(e) => onChange({ ...rule, op: 'eq', value: e.target.value === 'true' })}
        >
          <option value="true">yes</option>
          <option value="false">no</option>
        </Select>
      ) : rule.op === 'between' ? (
        <>
          {[0, 1].map((i) => (
            <Input
              key={i}
              aria-label={i ? 'To' : 'From'}
              type={inputType}
              value={String(values[i] ?? '')}
              onChange={(e) => {
                const next = [...values]
                next[i] = kind === 'number' ? num(e.target.value) : e.target.value
                onChange({ ...rule, values: next })
              }}
              className={cn('w-36', PHONE_FILL)}
            />
          ))}
        </>
      ) : rule.op === 'in' || rule.op === 'not_in' ? (
        <Input
          aria-label="Values, separated by commas"
          placeholder="a, b, c"
          value={(rule.values ?? []).join(', ')}
          onChange={(e) =>
            onChange({
              ...rule,
              values: e.target.value
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean),
            })
          }
          className={cn('w-56', PHONE_FILL)}
        />
      ) : rule.op === 'empty' || rule.op === 'not_empty' ? null : rating ? (
        <Select
          aria-label="Value"
          className={PHONE_FILL}
          value={String(rule.value ?? '')}
          onChange={(e) => onChange({ ...rule, value: Number(e.target.value) })}
        >
          {[...new Set([...STARS, ...(typeof rule.value === 'number' ? [rule.value] : [])])].map((v) => (
            <option key={v} value={v}>
              {starsText(v)}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          aria-label="Value"
          type={inputType}
          value={String(rule.value ?? '')}
          onChange={(e) =>
            onChange({ ...rule, value: inputType === 'number' ? num(e.target.value) : e.target.value })
          }
          className={cn('w-48', PHONE_FILL)}
        />
      )}
      <Button variant="ghost" size="icon-sm" aria-label="Remove rule" onClick={onRemove}>
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  )
}
