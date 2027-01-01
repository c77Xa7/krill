import { useId, useState, type ReactNode } from 'react'

import type { TermKind } from '@/features/radio/api'
import { useTerms } from '@/features/radio/terms'
import { TagInput } from '@/features/tags/tag-input'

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

/** A term's text box: the one the tag editors use, which knows the genres itself. Moods and styles
 * are suggested from the shared list. */
function TermBox({
  kind,
  label,
  value,
  onValue,
  placeholder,
}: {
  kind: TermKind
  label: string
  value: string
  onValue: (v: string) => void
  placeholder?: string
}) {
  const id = useId()
  const terms = useTerms(kind, kind !== 'genre')
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <TagInput
        id={id}
        field={kind}
        value={value}
        onValue={onValue}
        suggestions={kind === 'genre' ? undefined : (terms.data ?? []).map((t) => t.name)}
        placeholder={placeholder}
      />
    </div>
  )
}

/** One mood or style, from the list or new. */
export function TermInput({
  value,
  onChange,
  ...props
}: {
  kind: TermKind
  label: string
  value: string | null | undefined
  onChange: (v: string | null) => void
}) {
  return <TermBox {...props} value={value ?? ''} onValue={(v) => onChange(v || null)} />
}

/** Several genres, parted by ";" as in the tag editors (a typed or pasted comma becomes one). The
 * server gives a name the library has its spelling. */
export function GenresInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join('; '))
  return (
    <TermBox
      kind="genre"
      label="Genres"
      placeholder="Separate several with ;"
      value={text}
      onValue={(v) => {
        const next = v.replaceAll(',', ';')
        setText(next)
        onChange(next.split(';').map((g) => g.trim()).filter(Boolean)) // prettier-ignore
      }}
    />
  )
}
