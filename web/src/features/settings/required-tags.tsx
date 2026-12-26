import { Plus, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { tagKey } from '@/features/settings/flag-rules'
import { plural } from '@/features/library/format'
import { fieldName } from '@/features/tidy/api'

const COMMON_TAGS = ['title', 'artist', 'album', 'albumartist', 'genre', 'label', 'date', 'tracknumber', 'composer'] // prettier-ignore

/** The tags every track should have, as chips; each add or removal saves at once. */
export function RequiredTags({
  fields,
  onChange,
  missing,
}: {
  fields: string[]
  onChange: (f: string[]) => void
  /** How many tracks lack each tag; its tags are the ones offered. */
  missing?: Record<string, number>
}) {
  const offered = missing ? Object.keys(missing) : COMMON_TAGS
  const count = (f: string) =>
    missing?.[f] != null && <span className="font-mono text-[12px]">{missing[f].toLocaleString()}</span>
  const [text, setText] = useState('')
  const add = (names: string[]) => {
    const keys = names.map(tagKey)
    const bad = keys.findIndex((k) => k === null)
    if (bad >= 0) {
      toast.error(`“${names[bad].trim()}” can’t be a tag’s name.`)
      return
    }
    onChange([...new Set([...fields, ...(keys as string[])])])
    setText('')
  }
  const submit = () => {
    const names = text.split(',').filter((n) => n.trim())
    if (names.length) add(names)
  }
  return (
    <div className="flex flex-col gap-2">
      <ul aria-label="Tags every track should have" className="flex flex-wrap gap-1.5">
        {fields.map((f) => (
          <li
            key={f}
            className="flex h-8 items-center gap-1 rounded-full border-2 border-outline bg-primary pr-1 pl-3 text-[13px] font-medium text-primary-foreground"
          >
            {fieldName(f)} {count(f)}
            <button
              type="button"
              aria-label={`Remove ${fieldName(f)}`}
              onClick={() => onChange(fields.filter((x) => x !== f))}
              className="relative flex size-5 items-center justify-center rounded-full pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
        {offered
          .filter((f) => !fields.includes(f))
          .map((f) => (
            <li key={f}>
              <button
                type="button"
                aria-label={`Add ${fieldName(f)}${missing?.[f] != null ? `, ${plural(missing[f], 'track')} without` : ''}`}
                onClick={() => add([f])}
                className="flex h-8 items-center gap-1 rounded-full border-2 border-dashed border-outline/50 px-3 text-[13px] text-muted-foreground hover:border-outline hover:text-foreground"
              >
                <Plus className="size-3.5" aria-hidden="true" /> {fieldName(f)} {count(f)}
              </button>
            </li>
          ))}
      </ul>
      <form
        className="flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Input
          aria-label="Another tag"
          placeholder="Another tag, e.g. mood"
          value={text}
          autoCapitalize="none"
          onChange={(e) => setText(e.target.value)}
          onBlur={submit}
        />
        <Button type="submit" variant="outline" disabled={!text.trim()}>
          Add
        </Button>
      </form>
    </div>
  )
}
