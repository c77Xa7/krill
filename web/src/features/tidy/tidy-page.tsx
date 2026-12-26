import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import { plural } from '@/features/library/format'
import { ReorganiseBox, useReorganise } from '@/features/plans/plan-dialogs'
import { applyInBackground } from '@/features/plans/apply-toast'
import {
  COMPANY_FIELDS,
  createTidyPlan,
  fieldName,
  findTidyGroups,
  listTidyFields,
  type TidyGroup,
  type TidyOptions,
} from '@/features/tidy/api'
import { cn } from '@/lib/utils'

const OPTIONS: { id: keyof TidyOptions; label: string; hint: string }[] = [
  { id: 'accents', label: 'Ignore accents', hint: 'Björk and Bjork' },
  { id: 'punctuation', label: 'Ignore punctuation and spaces', hint: 'Hip-Hop, Hip Hop, HipHop' },
  { id: 'ampersand', label: '&, + and ’n’ mean “and”', hint: 'Drum & Bass, Drum and Bass' },
  { id: 'the', label: 'Ignore “The”', hint: 'The Trilogy Tapes, Trilogy Tapes' },
  { id: 'company', label: 'Ignore Records, Music, Ltd…', hint: 'Warp, Warp Records' },
  { id: 'similar', label: 'One letter apart', hint: 'Ninja Tune, Ninja Tunes (6+ letters)' },
  {
    id: 'several',
    label: 'Several in one value',
    hint: 'Electronic / Experimental becomes Electronic; Experimental',
  },
]

const DEFAULTS: TidyOptions = {
  accents: true,
  punctuation: true,
  ampersand: true,
  the: true,
  company: false,
  similar: true,
  several: true,
}

type Choice = { on: boolean; to: string }

/** Tidy values: a tag field's values that look like one value written differently, each group
 * merged into the value the user keeps, all in one plan applied from Apply (decision 129). */
export function TidyPage() {
  const qc = useQueryClient()
  const fields = useQuery({ queryKey: ['tidy-fields'], queryFn: listTidyFields })
  const [field, setField] = useState('')
  const [options, setOptions] = useState<TidyOptions>(DEFAULTS)
  const [asked, setAsked] = useState<{ field: string; options: TidyOptions } | null>(null)

  // Genre to start with, or the most used field.
  const names = fields.data?.map((f) => f.name) ?? []
  const current = field || (names.includes('genre') ? 'genre' : (names[0] ?? ''))
  function pick(f: string) {
    setField(f)
    setOptions((o) => ({ ...o, company: COMPANY_FIELDS.test(f) }))
  }

  const groups = useQuery({
    queryKey: ['tidy-groups', asked],
    queryFn: () => findTidyGroups(asked?.field ?? '', asked?.options ?? DEFAULTS),
    enabled: asked !== null,
    staleTime: 0,
  })
  // Each group's tick and kept value: the defaults until the user changes one, again for new results.
  const [edits, setEdits] = useState<{ of: unknown; list: Choice[] }>({ of: null, list: [] })
  const choices: Choice[] =
    edits.of === groups.data
      ? edits.list
      : (groups.data?.groups ?? []).map((g) => ({ on: !g.similar && !g.several, to: g.suggested }))
  const setChoices = (f: (all: Choice[]) => Choice[]) => setEdits({ of: groups.data, list: f(choices) })

  const chosen = (groups.data?.groups ?? [])
    .map((g, i) => ({ g, c: choices[i] }))
    .filter((x): x is { g: TidyGroup; c: Choice } => !!x.c?.on && x.c.to.trim() !== '')
  const tracks = chosen.reduce(
    (n, { g, c }) => n + g.values.filter((v) => v.value !== c.to.trim()).reduce((m, v) => m + v.tracks, 0),
    0,
  )

  const [reorganise, setReorganise] = useReorganise(chosen.length ? [groups.data?.field ?? current] : [])
  const plan = useMutation({
    mutationFn: () =>
      createTidyPlan(
        groups.data?.field ?? current,
        chosen.map(({ g, c }) => ({ values: g.values.map((v) => v.value), to: c.to.trim() })),
        reorganise,
      ),
    onSuccess: (p) => void applyInBackground(qc, p.id, `Tidying ${fieldName(groups.data?.field ?? current)}`),
    onError: (e) => toast.error(e.message),
  })

  function onFind(e: FormEvent) {
    e.preventDefault()
    if (current) setAsked({ field: current, options })
  }
  const set = (i: number, c: Partial<Choice>) =>
    setChoices((all) => all.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const allOn = choices.length > 0 && choices.every((c) => c.on)

  return (
    <>
      <BrowseHeader title={<span className="font-bold">Tidy Values</span>} />
      <form
        onSubmit={onFind}
        aria-label="Find values to tidy"
        className="flex flex-col gap-3 border-b-2 border-outline px-6 py-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[13px] font-medium">
            Field
            <Select
              size="sm"
              className="max-md:h-10 max-md:text-base"
              value={current}
              onChange={(e) => pick(e.target.value)}
              disabled={!fields.data}
            >
              {fields.data?.map((f) => (
                <option key={f.name} value={f.name}>
                  {fieldName(f.name)} ({plural(f.tracks, 'track')})
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit" size="sm" disabled={!current || groups.isFetching}>
            <Search aria-hidden="true" /> {groups.isFetching ? 'Looking…' : 'Find similar values'}
          </Button>
        </div>
        <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
          <legend className="sr-only">Count as the same</legend>
          {OPTIONS.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-[13px]" title={o.hint}>
              <input
                type="checkbox"
                checked={options[o.id] ?? false}
                onChange={(e) => setOptions((x) => ({ ...x, [o.id]: e.target.checked }))}
                className="size-4 accent-[var(--krill-accent)]"
              />
              {o.label}
            </label>
          ))}
        </fieldset>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {fields.isError && <Notice title="Couldn’t load the fields">{fields.error.message}</Notice>}
        {!asked && (
          <p className="max-w-[65ch] text-muted-foreground">
            Pick a field and find values that look like one value written differently, such as “The Trilogy
            Tapes” and “Trilogy Tapes”, or several values written as one, such as “Electronic / Experimental”.
            Choose the value to keep in each group; “;” separates values, so “Electronic; Experimental” is
            two. Apply changes the files straight away, and you can undo it.
          </p>
        )}
        {groups.isError && <Notice title="Couldn’t look">{groups.error.message}</Notice>}
        {groups.data && (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <p role="status" className="text-[13px] text-muted-foreground">
                {groups.data.groups.length
                  ? `${plural(groups.data.groups.length, 'group')} among ${plural(groups.data.distinct, 'value')} of ${fieldName(groups.data.field)}${groups.data.truncated ? ' (the first ones only)' : ''}.`
                  : `No similar values among ${plural(groups.data.distinct, 'value')} of ${fieldName(groups.data.field)}.`}
              </p>
              {choices.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setChoices((all) => all.map((c) => ({ ...c, on: !allOn })))}
                >
                  {allOn ? 'Untick all' : 'Tick all'}
                </Button>
              )}
            </div>
            <p className="mb-3 max-w-[75ch] text-[13px] text-muted-foreground">
              Each row is one value spelled in different ways. On the left are the spellings found in your
              files, with how many tracks use each; click one to use it. On the right is what every spelling
              in the row becomes. “;” splits it into separate values.
            </p>
            <ul className="flex flex-col gap-3" aria-label="Similar values">
              {groups.data.groups.map((g, i) => (
                <GroupRow
                  key={g.values.map((v) => v.value).join('\u0000')}
                  group={g}
                  choice={choices[i]}
                  onChange={(c) => set(i, c)}
                />
              ))}
            </ul>
          </>
        )}
      </div>
      {groups.data && groups.data.groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-4 border-t-2 border-outline px-6 py-3">
          <span className="text-[13px] font-medium" role="status">
            {chosen.length
              ? `${plural(chosen.length, 'group')} · about ${plural(tracks, 'track')} to change`
              : 'No group ticked'}
          </span>
          <div className="min-w-0 flex-1">
            <ReorganiseBox checked={reorganise} onChange={setReorganise} />
          </div>
          <Button onClick={() => plan.mutate()} disabled={!chosen.length || plan.isPending}>
            {plan.isPending ? 'Preparing…' : 'Apply'}
          </Button>
        </div>
      )}
    </>
  )
}

function GroupRow({
  group,
  choice,
  onChange,
}: {
  group: TidyGroup
  choice: Choice | undefined
  onChange: (c: Partial<Choice>) => void
}) {
  const to = choice?.to ?? group.suggested
  const name = useMemo(() => group.values.map((v) => v.value).join(', '), [group])
  const parts = [...new Set(to.split(';').map((v) => v.trim()))].filter(Boolean)
  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border-2 border-outline p-3 sm:flex-row sm:items-center',
        !choice?.on && 'opacity-70',
      )}
    >
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={choice?.on ?? false}
          onChange={(e) => onChange({ on: e.target.checked })}
          aria-label={`Merge ${name}`}
          className="size-4 accent-[var(--krill-accent)]"
        />
        {group.several && (
          <span
            className="rounded-full border-2 border-outline px-2 text-[11px] font-semibold"
            title="One value that looks like several: “;” splits it into separate values"
          >
            Several
          </span>
        )}
        {group.similar && (
          <span
            className="rounded-full border-2 border-outline px-2 text-[11px] font-semibold"
            title="Spelled one letter apart: check these are the same"
          >
            Similar
          </span>
        )}
      </label>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5" role="group" aria-label={`Values: ${name}`}>
        {group.values.map((v) => (
          <button
            key={v.value}
            type="button"
            aria-pressed={to === v.value}
            onClick={() => onChange({ to: v.value, on: true })}
            title="Use this spelling"
            className={cn(
              'rounded-full border-2 px-2.5 py-0.5 text-left text-[13px] whitespace-pre-wrap',
              to === v.value
                ? 'border-outline bg-primary font-semibold text-primary-foreground'
                : 'border-outline/40 hover:border-outline',
            )}
          >
            {v.value}
            <span className="ml-1.5 font-mono text-[11px] opacity-70">{v.tracks.toLocaleString()}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-1 text-[13px]">
        <label className="flex items-center gap-2">
          <span className="shrink-0 text-muted-foreground">Change all to</span>
          <Input
            size="sm"
            value={to}
            onChange={(e) => onChange({ to: e.target.value })}
            className="w-56"
            aria-label={`New value for ${name}`}
          />
        </label>
        {parts.length > 1 && (
          <span className="self-end text-[12px] text-muted-foreground">
            {parts.length} separate values: {parts.join(', ')}
          </span>
        )}
      </div>
    </li>
  )
}
