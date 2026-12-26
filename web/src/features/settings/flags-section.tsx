import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useDeferredValue, useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { FLAG_RULES, findFlags, useFlagRules, type CustomRule } from '@/features/library/flags'
import { plural } from '@/features/library/format'
import { describeRule } from '@/features/settings/flag-rules'
import { RequiredTags } from '@/features/settings/required-tags'
import { Section } from '@/features/settings/section'
import { FIELDS, FilterBuilder, cleanGroup, emptyRule } from '@/features/tracks/filter-builder'

const CHECK = 'size-4 shrink-0 accent-[var(--krill-accent)]'

/** Which problems put the issue icon on an album's cover (Grid options, Issue icon). */
export function FlagsSection() {
  const [value, set] = useFlagRules()
  const [editing, setEditing] = useState<CustomRule | null>(null)
  const on = new Set(value.rules)
  const saveRule = (r: CustomRule) =>
    set({
      ...value,
      custom: value.custom.some((c) => c.id === r.id)
        ? value.custom.map((c) => (c.id === r.id ? r : c))
        : [...value.custom, r],
    })
  return (
    <Section
      folded
      title="Issue Flags"
      description="An album that breaks any rule ticked here says so on its page, and gets a warning icon on its cover when Issue icon is on in Grid options. The Health page has the fixes."
    >
      <ul aria-label="Issue rules" className="flex flex-col gap-1">
        {FLAG_RULES.map((r) => (
          <li key={r.id}>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={on.has(r.id)}
                onChange={(e) =>
                  set({
                    ...value,
                    rules: FLAG_RULES.map((x) => x.id).filter((id) =>
                      id === r.id ? e.target.checked : on.has(id),
                    ),
                  })
                }
                className={CHECK}
              />
              {r.label}
            </label>
            {r.id === 'missing_tags' && on.has(r.id) && (
              <div className="mb-2 ml-6">
                <RequiredTags fields={value.fields} onChange={(fields) => set({ ...value, fields })} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-bold">Your rules</h3>
        {value.custom.length > 0 && (
          <ul aria-label="Your issue rules" className="flex flex-col gap-1">
            {value.custom.map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={r.on}
                    onChange={(e) => saveRule({ ...r, on: e.target.checked })}
                    className={CHECK}
                  />
                  <span className="min-w-0 break-words">{r.name}</span>
                </label>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Edit ${r.name}`}
                  onClick={() => setEditing(r)}
                >
                  <Pencil aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${r.name}`}
                  onClick={() => set({ ...value, custom: value.custom.filter((c) => c.id !== r.id) })}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[13px] text-muted-foreground">
          Build a rule from any field or tag, or describe the problem to the assistant and it proposes the
          rule for you to approve.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() =>
            setEditing({
              id: `custom:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
              name: '',
              when: 'any',
              filter: { op: 'and', rules: [{ field: 'tag:label', op: 'empty', value: '' }] },
              field: 'year',
              on: true,
            })
          }
        >
          <Plus aria-hidden="true" /> Add rule
        </Button>
      </div>
      {editing && (
        <RuleDialog
          key={editing.id}
          rule={editing}
          onClose={() => setEditing(null)}
          onSave={(r) => {
            saveRule(r)
            setEditing(null)
          }}
        />
      )}
    </Section>
  )
}

function RuleDialog({
  rule,
  onSave,
  onClose,
}: {
  rule: CustomRule
  onSave: (r: CustomRule) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(rule)
  const filter = draft.when === 'differs' ? null : cleanGroup(draft.filter ?? { op: 'and', rules: [] })
  const field = draft.when === 'differs' ? draft.field : null
  const complete = !!filter || !!field
  const suggested = complete ? describeRule({ when: draft.when, filter, field }) : ''
  const ready: CustomRule = { ...draft, filter, field, name: draft.name.trim() || suggested.slice(0, 80) }
  // Try the rule on the library while it is being made; its name changes nothing.
  const probe = useDeferredValue(
    JSON.stringify({ custom: [{ ...ready, name: 'x' }], rules: [], fields: [], album_id: null }),
  )
  const found = useQuery({
    queryKey: ['album-flags', probe],
    queryFn: () => findFlags(JSON.parse(probe) as Parameters<typeof findFlags>[0]),
    enabled: complete,
    placeholderData: keepPreviousData,
    retry: false,
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    e.stopPropagation() // the Settings form around the dialog, for React
    if (complete && !found.isError) onSave(ready)
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl overflow-y-auto">
        <div>
          <DialogTitle>{rule.name ? 'Edit Rule' : 'New Issue Rule'}</DialogTitle>
          <DialogDescription className="mt-1">
            What is wrong with an album? Krill marks every album the rule finds and never changes a file.
          </DialogDescription>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            Flag an album when
            <Select
              value={draft.when}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  when: e.target.value as CustomRule['when'],
                  filter: draft.filter ?? { op: 'and', rules: [emptyRule()] },
                  field: draft.field ?? 'year',
                })
              }
            >
              <option value="any">any of its tracks matches</option>
              <option value="all">every one of its tracks matches</option>
              <option value="differs">its tracks do not all have the same</option>
            </Select>
          </label>
          {draft.when === 'differs' ? (
            <SameField value={draft.field ?? ''} onChange={(f) => setDraft({ ...draft, field: f })} />
          ) : (
            <FilterBuilder
              group={draft.filter ?? { op: 'and', rules: [] }}
              onChange={(g) => setDraft({ ...draft, filter: g })}
            />
          )}
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            Shown on the album as
            <Input
              value={draft.name}
              maxLength={80}
              placeholder={suggested || 'What is wrong'}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <p role="status" className="text-[13px] text-muted-foreground">
            {!complete
              ? 'Fill in the rule to see which albums it finds.'
              : found.isError
                ? found.error.message
                : found.data
                  ? `${plural(found.data.length, 'album')} in your library now.`
                  : 'Checking your library…'}
          </p>
          <div className="button-row justify-end">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!complete || found.isError}>
              Save rule
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const TAG = 'tag:'

function SameField({ value, onChange }: { value: string; onChange: (field: string) => void }) {
  const other = value.startsWith(TAG) && !FIELDS.some((f) => f.id === value)
  return (
    <div className="flex flex-wrap gap-2">
      <Select
        aria-label="Field"
        value={other ? TAG : value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1"
      >
        {FIELDS.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
        <option value={TAG}>Other tag…</option>
      </Select>
      {other && (
        <Input
          aria-label="Tag name"
          placeholder="tag name, e.g. mood"
          autoCapitalize="none"
          value={value.slice(TAG.length)}
          onChange={(e) => onChange(TAG + e.target.value.toLowerCase())}
          className="min-w-0 flex-1 font-mono"
        />
      )}
    </div>
  )
}
