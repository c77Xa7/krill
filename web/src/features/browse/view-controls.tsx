import {
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowUpNarrowWide,
  Bold,
  Filter,
  Italic,
  LayoutGrid,
  Maximize2,
  Minimize2,
  WrapText,
} from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { ColorPicker } from '@/components/ui/color-picker'
import { Select } from '@/components/ui/select'
import { Segmented } from '@/components/ui/segmented'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  GRID_SIZE,
  PHONE_COLS,
  PHONE_COLS_DEFAULT,
  GRID_GAPS,
  DESK_COLS,
  fieldStyle,
  orderedFields,
  pillSize,
  type Corner,
  type FieldStyle,
  type FontSize,
  type GridField,
  type TextSpacing,
  type GridStore,
  type Placement,
} from '@/features/browse/cover-grid'
import type { FilterGroup } from '@/features/library/api'
import {
  FilterBuilder,
  cleanGroup,
  countRules,
  emptyRule,
  type FilterField,
} from '@/features/tracks/filter-builder'
import { ViewControl } from '@/features/shell/view-menu'
import { isNative } from '@/lib/platform'
import { PRESETS } from '@/lib/theme'
import { cn } from '@/lib/utils'

/** A page's filter: the popover filters by any track field (albums and artists match
 * when one of their tracks does), or by the list's own `fields` (stations, mixes). */
export function FilterButton({
  group,
  onChange,
  what,
  fields,
  downloaded,
  issues,
}: {
  group: FilterGroup
  onChange: (g: FilterGroup) => void
  what: string
  fields?: FilterField[]
  /** "Downloads only", which the Android app adds to the filters (useDownloadedOnly). */
  downloaded?: { on: boolean; set: (on: boolean) => void }
  /** "Albums with issues only" (useIssuesOnly). */
  issues?: {
    on: boolean
    set: (on: boolean) => void
    options: { id: string; label: string }[]
    picked: string[]
    error: string | null
    pick: (ids: string[]) => void
  }
}) {
  return (
    <FilterPopover
      what={what}
      count={
        countRules(cleanGroup(group)) +
        (downloaded?.on ? 1 : 0) +
        (issues?.on ? issues.picked.length || 1 : 0)
      }
      onClear={() => {
        onChange({ op: 'and', rules: [] })
        downloaded?.set(false)
        issues?.set(false)
        issues?.pick([])
      }}
      onOpen={() => !group.rules?.length && onChange({ op: 'and', rules: [emptyRule(fields?.[0].id)] })}
    >
      {downloaded && isNative() && (
        <label className="mb-2 flex min-h-9 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={downloaded.on} onChange={(e) => downloaded.set(e.target.checked)} />
          Downloads only
        </label>
      )}
      {issues && (
        <label
          title="Issue flags are chosen in Settings, Library"
          className="mb-2 flex min-h-9 items-center gap-2 text-sm font-semibold"
        >
          <input type="checkbox" checked={issues.on} onChange={(e) => issues.set(e.target.checked)} />
          Issue flags only
        </label>
      )}
      {issues?.on && (
        <div className="mb-3 rounded-lg border-2 border-outline px-3 py-1">
          {issues.error && (
            <p role="alert" className="text-[13px] text-destructive">
              Krill couldn’t look for issues, so nothing is listed: {issues.error}
            </p>
          )}
          <Fold
            id="issues"
            title={issues.picked.length ? `Issues, ${issues.picked.length} picked` : 'Issues, any'}
          >
            <fieldset className="grid gap-x-4 sm:grid-cols-2">
              <legend className="sr-only">With any of these issues</legend>
              {issues.options.map((o) => (
                <label key={o.id} className="flex min-h-9 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={issues.picked.includes(o.id)}
                    onChange={(e) =>
                      issues.pick(
                        e.target.checked ? [...issues.picked, o.id] : issues.picked.filter((p) => p !== o.id),
                      )
                    }
                  />
                  <span className="min-w-0 break-words">{o.label}</span>
                </label>
              ))}
            </fieldset>
          </Fold>
        </div>
      )}
      <FilterBuilder group={group} onChange={onChange} fields={fields} />
    </FilterPopover>
  )
}

/** The filter every page shares (Filter in the header's View menu, which shows how many are on): its
 * filters in a popover, with Clear filter when any is on. */
export function FilterPopover({
  what,
  count: n,
  onClear,
  onOpen,
  className,
  children,
}: {
  what: string
  count: number
  onClear: () => void
  onOpen?: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <ViewControl
      id="filter"
      Icon={Filter}
      label="Filter"
      name={n ? `Filter ${what}, ${n} on` : `Filter ${what}`}
      detail={n ? `${n} on` : undefined}
      count={n}
      onOpen={onOpen}
    >
      {(trigger, panel) => (
        <Popover {...panel.root}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="end"
            className={cn('max-h-[70dvh] w-max max-w-[calc(100vw-2rem)] overflow-y-auto', className)}
            {...panel.content}
          >
            {children}
            {n > 0 && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={onClear}>
                Clear filter
              </Button>
            )}
          </PopoverContent>
        </Popover>
      )}
    </ViewControl>
  )
}

/** A page's sort order (Sort in the header's View menu): pick a field, then the direction. */
export function SortButton<F extends string>({
  fields,
  field,
  desc,
  onChange,
  what,
}: {
  fields: { id: F; label: string }[]
  field: F
  desc: boolean
  onChange: (field: F, desc: boolean) => void
  what: string
}) {
  const label = fields.find((f) => f.id === field)?.label ?? field
  return (
    <ViewControl
      id="sort"
      Icon={desc ? ArrowDownWideNarrow : ArrowUpNarrowWide}
      label="Sort"
      name={`Sort ${what}: ${label}, ${desc ? 'descending' : 'ascending'}`}
      detail={label}
    >
      {(trigger, panel) => (
        <DropdownMenu {...panel.root}>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-96 overflow-y-auto" {...panel.content}>
            <DropdownMenuLabel>Sort By</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={field} onValueChange={(v) => onChange(v as F, desc)}>
              {fields.map((f) => (
                <DropdownMenuRadioItem key={f.id} value={f.id}>
                  {f.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onChange(field, !desc)}>
              {desc ? <ArrowUpNarrowWide aria-hidden="true" /> : <ArrowDownWideNarrow aria-hidden="true" />}
              {desc ? 'Ascending' : 'Descending'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </ViewControl>
  )
}

const PLACEMENTS: { value: Placement; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'text', label: 'Text' },
  { value: 'pill', label: 'Pill' },
]
const SPACINGS: { value: TextSpacing; label: string }[] = [
  { value: 'xs', label: 'XS' },
  { value: 's', label: 'S' },
  { value: 'm', label: 'M' },
  { value: 'l', label: 'L' },
  { value: 'xl', label: 'XL' },
]
/** Which of the folded parts are open, while the app runs. */
const opened = { spacing: false, fields: false, issues: false }

/** A part of a popover that opens and closes under its heading, its height sliding. */
function Fold({ id, title, children }: { id: keyof typeof opened; title: string; children: ReactNode }) {
  const [open, setOpen] = useState(opened[id])
  const body = useId()
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={body}
        onClick={() => setOpen((opened[id] = !open))}
        className="-mx-1 flex min-h-9 items-center justify-between rounded-md px-1 text-[13px] font-semibold hover:bg-accent"
      >
        {title}
        {open ? (
          <Minimize2 className="size-4" aria-hidden="true" />
        ) : (
          <Maximize2 className="size-4" aria-hidden="true" />
        )}
      </button>
      {/* Hidden, not removed, when closed: the grid row can then slide both ways. */}
      <div
        id={body}
        className={cn(
          'grid transition-[grid-template-rows,opacity,visibility] duration-250 ease-(--ease-out-cubic)',
          open ? 'grid-rows-[1fr]' : 'invisible grid-rows-[0fr] opacity-0',
        )}
      >
        {/* The side padding leaves room for focus outlines inside the clip. */}
        <div className="-mx-1.5 min-h-0 overflow-hidden px-1.5">
          <div className="flex flex-col gap-3 pt-3 pb-1">{children}</div>
        </div>
      </div>
    </div>
  )
}

const SIZES: { value: FontSize; label: string }[] = [
  { value: 's', label: 'S' },
  { value: 'm', label: 'M' },
  { value: 'l', label: 'L' },
  { value: 'xl', label: 'XL' },
]
const PILL_SIZES = SIZES.filter((s) => s.value !== 'xl')
const CORNER_LABELS: Record<Corner, string> = {
  tl: 'Top left',
  tr: 'Top right',
  bl: 'Bottom left',
  br: 'Bottom right',
}

/** An on/off button of a field's look: the same size either way, filled with the accent when on. */
function StyleToggle({
  label,
  title,
  on,
  onClick,
  children,
}: {
  label: string
  title?: string
  on: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className={cn('max-sm:w-7', on && 'bg-primary text-primary-foreground hover:bg-primary')}
    >
      {children}
    </Button>
  )
}

const COLORS: { value: string; label: string }[] = [
  { value: '', label: 'Plain' },
  { value: 'accent', label: 'Accent' },
  { value: 'custom', label: 'Custom' },
]

/** Grid options: picture size, spacing, and which fields show on each album or artist, in what
 * order, under the picture as text or on it as pills, and how. */
export function GridFieldsButton<T>({
  store,
  fields: all,
  label,
  what,
  sizeLabel,
  issues = false,
  list = false,
}: {
  store: GridStore
  /** Offer the issue icon (albums). */
  issues?: boolean
  fields: GridField<T>[]
  label: string
  /** "album" or "artist", for "Show on each …". */
  what: string
  /** "Album art size" */
  sizeLabel?: string
  /** For a list of cards (stations): no columns, picture size, spacing or corners. */
  list?: boolean
}) {
  const d = store.use()
  const fields = orderedFields(d, all)
  const lead = all[0]?.id
  function style(id: string, change: Partial<FieldStyle>) {
    store.set({ ...d, fields: { ...d.fields, [id]: { ...fieldStyle(d, id, id === lead), ...change } } })
  }
  function move(i: number, by: -1 | 1) {
    const order = fields.map((f) => f.id)
    ;[order[i], order[i + by]] = [order[i + by], order[i]]
    store.set({ ...d, order })
  }
  return (
    <ViewControl id="view" Icon={LayoutGrid} label={label}>
      {(trigger, panel) => (
        <Popover {...panel.root}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="end"
            className="max-h-[75dvh] w-[min(29rem,calc(100vw-2rem))] overflow-y-auto"
            {...panel.content}
          >
            <div className="mb-3 flex flex-col gap-3">
              {!list && (
                <>
                  <div className="flex items-center justify-between gap-3 text-[13px] font-semibold lg:hidden">
                    Columns
                    <Segmented
                      label="Columns"
                      options={PHONE_COLS.map((n) => ({ value: String(n), label: String(n) }))}
                      value={String(d.cols ?? PHONE_COLS_DEFAULT)}
                      onChange={(v) => store.set({ ...d, cols: Number(v) })}
                      itemClassName="min-w-10"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 text-[13px] font-semibold max-lg:hidden">
                    Columns
                    <Segmented
                      label="Columns"
                      options={[
                        { value: 'auto', label: 'Auto' },
                        ...DESK_COLS.map((n) => ({ value: String(n), label: String(n) })),
                      ]}
                      value={d.deskCols ? String(d.deskCols) : 'auto'}
                      onChange={(v) => store.set({ ...d, deskCols: v === 'auto' ? undefined : Number(v) })}
                      itemClassName="min-w-8 px-2"
                    />
                  </div>
                  {!d.deskCols && (
                    <label className="flex items-center justify-between gap-3 text-[13px] font-semibold max-lg:hidden">
                      {sizeLabel}
                      <input
                        type="range"
                        min={GRID_SIZE.min}
                        max={GRID_SIZE.max}
                        step={GRID_SIZE.step}
                        value={d.size}
                        onChange={(e) => store.set({ ...d, size: Number(e.target.value) })}
                        className="w-40 accent-[var(--krill-accent)]"
                      />
                    </label>
                  )}
                  <Fold id="spacing" title="Spacing">
                    <div className="flex items-center justify-between gap-3 text-[13px] font-semibold">
                      Between covers
                      <Segmented
                        label="Spacing"
                        options={GRID_GAPS.map((n) => ({ value: String(n), label: String(n) }))}
                        value={String(
                          GRID_GAPS.reduce((a, b) => (Math.abs(b - d.gap) < Math.abs(a - d.gap) ? b : a)),
                        )}
                        onChange={(v) => store.set({ ...d, gap: Number(v) })}
                        itemClassName="min-w-8 px-2"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 text-[13px] font-semibold">
                      Text spacing
                      <Segmented
                        label="Text spacing"
                        options={SPACINGS}
                        value={d.lines ?? 'm'}
                        onChange={(lines) => store.set({ ...d, lines })}
                        itemClassName="min-w-9 px-2"
                      />
                    </div>
                  </Fold>
                </>
              )}
              {issues && (
                <label className="flex min-h-9 items-center justify-between gap-3 text-[13px] font-semibold">
                  Issue icon
                  <input
                    type="checkbox"
                    checked={!!d.issues}
                    onChange={(e) => store.set({ ...d, issues: e.target.checked })}
                    className="size-5 accent-[var(--krill-accent)]"
                  />
                </label>
              )}
              <div className="flex items-center justify-between gap-3 text-[13px] font-semibold">
                Pill size
                <Segmented
                  label="Pill size"
                  options={PILL_SIZES}
                  value={pillSize(d.pill)}
                  onChange={(pill) => store.set({ ...d, pill })}
                  fill
                  className="w-52"
                />
              </div>
            </div>
            <Fold id="fields" title={`Show on each ${what}`}>
              <ul className="flex flex-col gap-2">
                {fields.map((f, i) => {
                  const st = fieldStyle(d, f.id, f.id === lead)
                  const color = !st.color ? '' : st.color === 'accent' ? 'accent' : 'custom'
                  return (
                    <li
                      key={f.id}
                      className="flex flex-col gap-1.5 rounded-lg border-2 border-outline/30 p-2 text-[13px]"
                    >
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="max-sm:w-6"
                          aria-label={`Move ${f.label} up`}
                          disabled={i === 0}
                          onClick={() => move(i, -1)}
                        >
                          <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="max-sm:w-6"
                          aria-label={`Move ${f.label} down`}
                          disabled={i === fields.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowDown aria-hidden="true" />
                        </Button>
                        <span className="ml-1 min-w-0 flex-1 leading-tight font-medium">{f.label}</span>
                        {st.place !== 'off' && (
                          <>
                            <StyleToggle
                              label={`${f.label} bold`}
                              on={st.bold}
                              onClick={() => style(f.id, { bold: !st.bold })}
                            >
                              <Bold aria-hidden="true" />
                            </StyleToggle>
                            <StyleToggle
                              label={`${f.label} italic`}
                              on={st.italic}
                              onClick={() => style(f.id, { italic: !st.italic })}
                            >
                              <Italic aria-hidden="true" />
                            </StyleToggle>
                          </>
                        )}
                        <Segmented
                          size="sm"
                          label={f.label}
                          options={PLACEMENTS}
                          value={st.place}
                          onChange={(place) => style(f.id, { place })}
                        />
                      </div>
                      {st.place !== 'off' && (
                        // One row under the field's name, always the full width: every control keeps
                        // the same size in every field, and the space goes between them.
                        <div className="flex items-center justify-between gap-1.5">
                          <Segmented
                            label={`${f.label} size`}
                            options={st.place === 'pill' ? PILL_SIZES : SIZES}
                            itemClassName={st.place === 'pill' ? 'w-8 px-0' : 'w-9 px-0'}
                            value={st.place === 'pill' ? pillSize(st.font) : st.font}
                            onChange={(font) => style(f.id, { font })}
                          />
                          {st.place === 'text' && (
                            <StyleToggle
                              label={`${f.label} on the same line`}
                              title="Same line: sit on the line before, after a dot"
                              on={!!st.inline}
                              onClick={() => style(f.id, { inline: !st.inline })}
                            >
                              <WrapText aria-hidden="true" />
                            </StyleToggle>
                          )}
                          {st.place === 'pill' && (
                            <>
                              <Select
                                size="sm"
                                className="w-[4.75rem] shrink-0 pr-0.5 pl-1.5 text-[12px] whitespace-nowrap"
                                aria-label={`${f.label} pill colour`}
                                value={color}
                                onChange={(e) => {
                                  const v = e.target.value
                                  style(f.id, { color: v === 'custom' ? PRESETS[1].hex : v || undefined })
                                }}
                              >
                                {COLORS.map((c) => (
                                  <option key={c.value} value={c.value}>
                                    {c.label}
                                  </option>
                                ))}
                              </Select>
                              {color === 'custom' && st.color && (
                                <ColorPicker
                                  label={`${f.label} custom colour`}
                                  value={st.color}
                                  onChange={(hex) => style(f.id, { color: hex })}
                                  className="size-7"
                                />
                              )}
                            </>
                          )}
                          {st.place === 'pill' && !list && (
                            <Select
                              size="sm"
                              className="max-w-28 min-w-0 flex-1 pr-0.5 pl-1.5 text-[12px] whitespace-nowrap"
                              aria-label={`${f.label} corner`}
                              value={st.corner}
                              onChange={(e) => style(f.id, { corner: e.target.value as Corner })}
                            >
                              {(Object.keys(CORNER_LABELS) as Corner[]).map((c) => (
                                <option key={c} value={c}>
                                  {CORNER_LABELS[c]}
                                </option>
                              ))}
                            </Select>
                          )}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Fold>
          </PopoverContent>
        </Popover>
      )}
    </ViewControl>
  )
}
