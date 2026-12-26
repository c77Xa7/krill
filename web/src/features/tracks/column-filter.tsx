import { useQuery } from '@tanstack/react-query'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronDown, Filter, Replace, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { ColumnValues, FilterGroup, FilterRule } from '@/features/library/api'
import type { Target } from '@/features/plans/api'
import { kindOf } from '@/features/tracks/filter-builder'
import { FindReplaceDialog, tagField } from '@/features/tracks/find-replace-dialog'
import { cn } from '@/lib/utils'

/** A column filter, Excel style: a set of values kept (or, with `exclude`, dropped) plus whether
 * blank values stay; date columns keep the last so many days instead. */
export type Scalar = string | number | boolean
export type ColumnFilter = { values: Scalar[]; exclude: boolean; blanks: boolean } | { days: number }
export type ColumnFilters = Record<string, ColumnFilter>
export type SortDir = 'asc' | 'desc'
type Kind = ReturnType<typeof kindOf>

const rule = (field: string, op: FilterRule['op'], extra: Partial<FilterRule> = {}): FilterRule => ({
  field,
  op,
  value: null,
  values: null,
  ...extra,
})

/** The server filter for one column. */
export function columnGroup(field: string, f: ColumnFilter): FilterGroup {
  if ('days' in f) return { op: 'and', rules: [rule(field, 'last_days', { value: f.days })] }
  if (kindOf(field) === 'bool') {
    const kept = [true, false].filter((v) => f.values.includes(v) !== f.exclude)
    return { op: 'and', rules: kept.length === 1 ? [rule(field, 'eq', { value: kept[0] })] : [] }
  }
  const rules: (FilterRule | FilterGroup)[] = []
  if (f.exclude) {
    // not_in keeps blanks, so non-blank values are matched apart from the blanks choice.
    const cond = f.values.length ? [rule(field, 'not_in', { values: f.values })] : []
    rules.push({ op: 'and', rules: [...cond, rule(field, 'not_empty')] })
  } else if (f.values.length) {
    rules.push(rule(field, 'in', { values: f.values }))
  }
  if (f.blanks) rules.push(rule(field, 'empty'))
  return { op: 'or', rules }
}

/** A base filter with the column filters added (leaving one column out, for its value list). */
export function withColumnFilters(
  base: FilterGroup | null | undefined,
  filters: ColumnFilters,
  except?: string,
): FilterGroup | null {
  const cols = Object.entries(filters)
    .filter(([id]) => id !== except)
    .map(([id, f]) => columnGroup(id, f))
  if (!cols.length) return base ?? null
  return { op: 'and', rules: [...(base ? [base] : []), ...cols] }
}

export const isBlank = (v: unknown) => v == null || v === ''
const norm = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v)

/** Whether a raw value passes a column filter (tables that filter in the browser). */
export function matches(raw: unknown, f: ColumnFilter): boolean {
  if ('days' in f) return typeof raw === 'string' && Date.parse(raw) >= Date.now() - f.days * 86_400_000
  if (isBlank(raw)) return f.blanks
  const listed = f.values.some((v) => norm(v) === norm(raw))
  return listed !== f.exclude
}

/** Distinct values with counts, blanks first, for a column filtered in the browser. */
export function localValues(raws: unknown[], search: string): ColumnValues {
  const counts = new Map<unknown, { value: Scalar | null; count: number }>()
  for (const raw of raws) {
    const value = isBlank(raw) ? null : (raw as Scalar)
    const k = norm(value)
    const entry = counts.get(k)
    if (entry) entry.count++
    else counts.set(k, { value, count: 1 })
  }
  const s = search.toLowerCase()
  const values = [...counts.values()]
    .filter((v) => !s || (v.value != null && String(v.value).toLowerCase().includes(s)))
    .sort((a, b) => compareRaw(a.value, b.value))
  return { values, more: false }
}

/** Blanks first, then numbers by size and text without case, as the server sorts. */
export function compareRaw(a: unknown, b: unknown): number {
  if (isBlank(a) || isBlank(b)) return isBlank(a) ? (isBlank(b) ? 0 : -1) : 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true })
}

const SORT_TEXT: Record<Kind, [string, string]> = {
  text: ['Sort A to Z', 'Sort Z to A'],
  number: ['Sort smallest to largest', 'Sort largest to smallest'],
  date: ['Sort oldest to newest', 'Sort newest to oldest'],
  bool: ['Sort No to Yes', 'Sort Yes to No'],
}

/** The ▾ button in a column header: sort the column, filter it by its values, or (a tag column,
 * with `replaceTarget`: the tracks the table shows) find and replace in it. */
export function ColumnMenu({
  field,
  label,
  sort,
  onSort,
  filter,
  onFilter,
  values,
  valuesKey,
  format,
  replaceTarget,
}: {
  field: string
  label: string
  sort: SortDir | null
  onSort?: (dir: SortDir | null) => void
  filter: ColumnFilter | undefined
  onFilter: (f: ColumnFilter | null) => void
  /** The column's distinct values, narrowed by a search. */
  values: (search: string) => Promise<ColumnValues> | ColumnValues
  valuesKey: unknown[]
  format: (v: Scalar) => string
  replaceTarget?: Target | null
}) {
  const [open, setOpen] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const tag = replaceTarget ? tagField(field) : null
  const kind = kindOf(field)
  const close = () => setOpen(false)
  // Phones: menu rows like every other menu (components/ui/menu.tsx).
  const item =
    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-accent max-md:h-12 max-md:text-base'
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${label}: sort and filter${filter ? ' (filtered)' : ''}`}
            title="Sort and filter"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent hover:text-foreground',
              filter ? 'text-primary' : 'opacity-60 hover:opacity-100',
            )}
          >
            {filter ? (
              <Filter className="size-3.5 fill-current" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-2 max-md:px-3" aria-label={`${label} column`}>
          {onSort && (
            <div className="flex flex-col border-b-2 border-outline/30 pb-1">
              {(['asc', 'desc'] as const).map((dir, i) => (
                <button
                  key={dir}
                  type="button"
                  aria-pressed={sort === dir}
                  className={cn(item, sort === dir && 'font-semibold')}
                  onClick={() => {
                    onSort(dir)
                    close()
                  }}
                >
                  {dir === 'asc' ? (
                    <ArrowUpNarrowWide className="size-4" aria-hidden="true" />
                  ) : (
                    <ArrowDownWideNarrow className="size-4" aria-hidden="true" />
                  )}
                  {SORT_TEXT[kind][i]}
                </button>
              ))}
              {sort && (
                <button
                  type="button"
                  className={item}
                  onClick={() => {
                    onSort(null)
                    close()
                  }}
                >
                  <X className="size-4" aria-hidden="true" /> Clear sort
                </button>
              )}
            </div>
          )}
          {tag && (
            <div className="flex flex-col border-b-2 border-outline/30 py-1">
              <button
                type="button"
                className={item}
                onClick={() => {
                  close()
                  setReplacing(true)
                }}
              >
                <Replace className="size-4" aria-hidden="true" /> Find and replace…
              </button>
            </div>
          )}
          {kind === 'date' ? (
            <DaysForm filter={filter} onFilter={onFilter} onDone={close} label={label} />
          ) : (
            <ValuesForm
              filter={filter && 'values' in filter ? filter : undefined}
              onFilter={onFilter}
              onDone={close}
              values={values}
              valuesKey={valuesKey}
              format={format}
              label={label}
            />
          )}
        </PopoverContent>
      </Popover>
      {replacing && tag && replaceTarget && (
        <FindReplaceDialog
          field={tag}
          label={label}
          target={replaceTarget}
          onClose={() => setReplacing(false)}
        />
      )}
    </>
  )
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function ValuesForm({
  filter,
  onFilter,
  onDone,
  values,
  valuesKey,
  format,
  label,
}: {
  filter: { values: Scalar[]; exclude: boolean; blanks: boolean } | undefined
  onFilter: (f: ColumnFilter | null) => void
  onDone: () => void
  values: (search: string) => Promise<ColumnValues> | ColumnValues
  valuesKey: unknown[]
  format: (v: Scalar) => string
  label: string
}) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim(), 250)
  const list = useQuery({
    queryKey: [...valuesKey, q],
    queryFn: async () => values(q),
    staleTime: 30_000,
  })
  // Keys are JSON so 1 and "1" stay apart; with `exclude` the set holds the unticked values.
  const [exclude, setExclude] = useState(filter?.exclude ?? true)
  const [set, setSet] = useState(() => new Set((filter?.values ?? []).map((v) => JSON.stringify(v))))
  const [blanks, setBlanks] = useState(filter?.blanks ?? true)
  const shown = list.data?.values ?? []
  const checked = (v: Scalar | null) => (v === null ? blanks : set.has(JSON.stringify(v)) !== exclude)
  function tick(v: Scalar | null, on: boolean) {
    if (v === null) return setBlanks(on)
    setSet((old) => {
      const next = new Set(old)
      if (on !== exclude) next.add(JSON.stringify(v))
      else next.delete(JSON.stringify(v))
      return next
    })
  }
  const all = shown.length > 0 && shown.every((v) => checked(v.value))
  function tickAll() {
    if (!q) {
      // Every value, including ones past the list's limit.
      setExclude(!all)
      setSet(new Set())
      setBlanks(!all)
    } else for (const v of shown) tick(v.value, !all)
  }
  const none = !exclude && set.size === 0 && !blanks
  function apply(e: FormEvent) {
    e.preventDefault()
    if (none) return
    const vals = [...set].map((k) => JSON.parse(k) as Scalar)
    onFilter(exclude && !vals.length && blanks ? null : { values: vals, exclude, blanks })
    onDone()
  }
  return (
    <form onSubmit={apply} className="flex flex-col gap-2 pt-2">
      <Input
        size="sm"
        type="search"
        aria-label={`Search ${label} values`}
        placeholder="Search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <ul
        className="flex max-h-56 flex-col overflow-y-auto rounded-md border-2 border-outline/30 p-1 max-md:max-h-[40dvh]"
        aria-label={`${label} values`}
        aria-busy={list.isFetching}
      >
        {list.isPending && (
          <li className="p-1 text-[13px] text-muted-foreground max-md:text-base">Loading…</li>
        )}
        {list.isError && <li className="p-1 text-[13px] text-destructive">{list.error.message}</li>}
        {shown.length > 0 && (
          <li>
            <Tick
              checked={all}
              onChange={tickAll}
              label={q ? '(Select all search results)' : '(Select all)'}
            />
          </li>
        )}
        {shown.map((v) => (
          <li key={JSON.stringify(v.value)}>
            <Tick
              checked={checked(v.value)}
              onChange={(on) => tick(v.value, on)}
              label={v.value === null ? '(Blanks)' : format(v.value)}
              count={v.count}
            />
          </li>
        ))}
        {list.isSuccess && !shown.length && (
          <li className="p-1 text-[13px] text-muted-foreground max-md:text-base">No values match.</li>
        )}
      </ul>
      {list.data?.more && (
        <p className="text-[12px] text-muted-foreground">
          Showing the first {shown.length}. Search to find others.
        </p>
      )}
      <div className="flex items-center gap-2">
        {filter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onFilter(null)
              onDone()
            }}
          >
            Clear filter
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={none}>
          OK
        </Button>
      </div>
    </form>
  )
}

function Tick({
  checked,
  onChange,
  label,
  count,
}: {
  checked: boolean
  onChange: (on: boolean) => void
  label: string
  count?: number
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-[13px] hover:bg-accent max-md:min-h-11 max-md:text-base">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 shrink-0 accent-[var(--krill-accent)] max-md:size-5"
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count != null && (
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {count.toLocaleString()}
        </span>
      )}
    </label>
  )
}

function DaysForm({
  filter,
  onFilter,
  onDone,
  label,
}: {
  filter: ColumnFilter | undefined
  onFilter: (f: ColumnFilter | null) => void
  onDone: () => void
  label: string
}) {
  const [days, setDays] = useState(filter && 'days' in filter ? String(filter.days) : '')
  const n = Number(days)
  const ok = Number.isInteger(n) && n > 0 && n <= 36500
  return (
    <form
      className="flex flex-col gap-2 pt-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok) return
        onFilter({ days: n })
        onDone()
      }}
    >
      <label className="flex items-center gap-2 text-[13px]">
        {label} in the last
        <Input
          size="sm"
          type="number"
          min={1}
          max={36500}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          className="w-20"
        />
        days
      </label>
      <div className="flex items-center gap-2">
        {filter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onFilter(null)
              onDone()
            }}
          >
            Clear filter
          </Button>
        )}
        <Button type="submit" size="sm" className="ml-auto" disabled={!ok}>
          OK
        </Button>
      </div>
    </form>
  )
}
