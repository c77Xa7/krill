import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'

import { Input } from '@/components/ui/input'
import { listTerms, type TermKind } from '@/features/radio/api'

/** The shared genre, mood and style lists. Genres include the music library's own. */
export function useTerms(kind: TermKind) {
  return useQuery({ queryKey: ['vocab', kind], queryFn: () => listTerms(kind), staleTime: 60_000 })
}

/** Suggestions for an input: <input list={id}>. Of the genres only those something uses: the list in
 * Settings can hold others. */
export function TermList({ id, kind }: { id: string; kind: TermKind }) {
  const terms = useTerms(kind)
  return (
    <datalist id={id}>
      {terms.data
        ?.filter((t) => kind !== 'genre' || t.tracks || t.stations || t.mixes)
        .map((t) => (
          <option key={t.name} value={t.name} />
        ))}
    </datalist>
  )
}

export function FormRow({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        {label}
        {children}
      </label>
      {hint && <span className="text-[12px] text-muted-foreground">{hint}</span>}
    </div>
  )
}

/** One mood or style, from the list or new. */
export function TermInput({
  kind,
  label,
  value,
  onChange,
}: {
  kind: TermKind
  label: string
  value: string | null | undefined
  onChange: (v: string | null) => void
}) {
  const id = useId()
  return (
    <FormRow label={label}>
      <Input list={id} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} />
      <TermList id={id} kind={kind} />
    </FormRow>
  )
}

/** Several genres as chips; type one and press Enter, a comma or ";". A name the library has takes
 * its spelling; a new one is kept as typed. */
export function GenresInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const terms = useTerms('genre')
  /** Adds each name (typed or pasted, parted by "," or ";") that is not there yet. */
  function add(text: string) {
    const next = [...value]
    for (const n of text.split(/[,;]/).map((s) => s.trim())) {
      const same = (v: string) => v.toLowerCase() === n.toLowerCase()
      if (n && !next.some(same)) next.push(terms.data?.find((t) => same(t.name))?.name ?? n)
    }
    if (next.length !== value.length) onChange(next)
    setDraft('')
  }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault()
      add(draft)
    } else if (e.key === 'Backspace' && !draft && value.length) {
      onChange(value.slice(0, -1))
    }
  }
  return (
    <div className="flex flex-col gap-1 text-[13px] font-medium">
      <label htmlFor={id + 'in'}>Genres</label>
      <div className="flex flex-wrap items-center gap-1.5 rounded-md border-2 border-outline bg-surface-raised p-1.5">
        {value.map((g) => (
          <span
            key={g}
            className="flex items-center gap-1 rounded-full border-2 border-outline bg-surface px-2 py-px text-[12px]"
          >
            {g}
            <button
              type="button"
              aria-label={`Remove ${g}`}
              className="rounded-full hover:text-destructive"
              onClick={() => onChange(value.filter((v) => v !== g))}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          id={id + 'in'}
          list={id}
          value={draft}
          onChange={(e) => (/[,;]/.test(e.target.value) ? add(e.target.value) : setDraft(e.target.value))}
          onKeyDown={onKey}
          onBlur={() => add(draft)}
          placeholder={value.length ? '' : 'Type a genre, then Enter'}
          className="min-w-32 flex-1 bg-transparent px-1 py-0.5 font-normal outline-none"
        />
      </div>
      <TermList id={id} kind="genre" />
    </div>
  )
}
