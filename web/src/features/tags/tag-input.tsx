import { useQuery } from '@tanstack/react-query'
import { Check, Copy, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ComponentProps } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MenuHighlight } from '@/components/ui/menu'
import { suggestValues } from '@/features/library/api'
import { genreNames, useTerms } from '@/features/radio/terms'
import { fieldName } from '@/features/tidy/api'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// Numbers, years and long text: suggesting values already in the library does not help.
const NO_SUGGESTIONS = new Set(['tracknumber', 'tracktotal', 'discnumber', 'disctotal', 'lyrics', 'year', 'date', 'originalyear', 'originaldate', 'releasedate']) // prettier-ignore

/** The part being typed: the text after the last ";" (several values), and what comes before. */
export function currentPart(value: string): { head: string; part: string } {
  const cut = value.lastIndexOf(';')
  return cut < 0 ? { head: '', part: value.trim() } : { head: `${value.slice(0, cut + 1)} `, part: value.slice(cut + 1).trim() } // prettier-ignore
}

/** Copies a text box's text. Over plain HTTP browsers have no clipboard API: then the box itself
 * is copied from. */
async function copyFrom(input: HTMLInputElement) {
  try {
    await navigator.clipboard.writeText(input.value)
  } catch {
    input.select()
    if (!document.execCommand('copy')) throw new Error('no clipboard')
  }
}

/** The copy symbol at the end of a tag's text box: a tick for a moment once it is copied. */
function CopyButton({ field, input }: { field: string; input: () => HTMLInputElement | null }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  const name = `Copy ${fieldName(field).toLowerCase()}`
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={copied ? `${name}: copied` : name}
      title={name}
      className="h-full text-muted-foreground"
      // The box being typed in keeps its focus, and on phones its keyboard.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const el = input()
        if (el)
          copyFrom(el).then(
            () => setCopied(true),
            () => toast.error('Couldn’t copy. Select the text and copy it yourself.'),
          )
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  )
}

const MOST = 200 // suggestions shown: MusicBrainz has 2,200 genres

/** A tag field's text box that suggests values the library already has for that field, starting
 * with what is typed (for several values, the part after the last ";"). Arrows move through the
 * list, Enter picks, Escape closes it. With `suggestions` it offers those instead, and for genres
 * the list chosen in Settings: names with the typed text anywhere in them, and on a click too. */
export function TagInput({
  field,
  value,
  onValue,
  suggestions: given,
  ...props
}: { field: string; value: string; onValue: (v: string) => void; suggestions?: string[] } & Omit<
  ComponentProps<typeof Input>,
  'value' | 'onChange'
>) {
  const id = useId()
  const ref = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const { head, part } = currentPart(value)
  const [q, setQ] = useState(part)
  useEffect(() => {
    const t = setTimeout(() => setQ(part), 150)
    return () => clearTimeout(t)
  }, [part])
  const isGenre = field.toLowerCase() === 'genre'
  const terms = useTerms('genre', open && isGenre)
  const suggestions = isGenre ? genreNames(terms.data ?? []) : given
  const list = useQuery({
    queryKey: ['tag-suggest', field, q],
    queryFn: () => suggestValues(field, q),
    enabled: open && !suggestions && q !== '' && !NO_SUGGESTIONS.has(field.toLowerCase()),
    staleTime: 60_000,
  })
  // Where the typed text is in a name; names that start with it come first.
  const at = (v: string) => v.toLowerCase().indexOf(part.toLowerCase())
  const found = suggestions?.filter((v) => at(v) >= 0).sort((a, b) => Number(at(a) > 0) - Number(at(b) > 0))
  const items = (found ?? list.data ?? []).filter((v) => v !== part).slice(0, MOST)
  const shown = open && (!!suggestions || q !== '') && items.length > 0

  // Escape closes the list, not the dialog around it: the dialog listens on the document, so
  // the key is claimed on the window, which hears it first.
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.activeElement !== ref.current) return
      e.preventDefault()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  function pick(v: string) {
    onValue(head + v)
    setOpen(false)
    setActive(-1)
  }
  return (
    <div data-lift="" className="relative">
      <Input
        {...props}
        ref={ref}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        aria-activedescendant={shown && active >= 0 ? `${id}-${active}` : undefined}
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onValue(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onClick={(e) => {
          if (suggestions) setOpen(true)
          props.onClick?.(e)
        }}
        onBlur={(e) => {
          setOpen(false)
          props.onBlur?.(e)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
            setActive((a) => Math.min(a + 1, items.length - 1))
          } else if (e.key === 'ArrowUp' && shown) {
            e.preventDefault()
            setActive((a) => Math.max(a - 1, -1))
          } else if (e.key === 'Enter' && shown && active >= 0) {
            e.preventDefault()
            pick(items[active])
          }
          props.onKeyDown?.(e)
        }}
        className={cn(props.className, 'pr-19')}
      />
      {value !== '' && !props.disabled && !props.readOnly && (
        <span className="absolute inset-y-1 right-1 flex">
          <CopyButton field={field} input={() => ref.current} />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Clear ${fieldName(field).toLowerCase()}`}
            title={`Clear ${fieldName(field).toLowerCase()}`}
            className="h-full text-muted-foreground"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onValue('')
              setOpen(false)
              ref.current?.focus()
            }}
          >
            <X aria-hidden="true" />
          </Button>
        </span>
      )}
      {shown && (
        <ul
          id={id}
          // In a sheet the list can open past the bottom edge (the on-screen keyboard's top).
          ref={(ul) => ul?.scrollIntoView?.({ block: 'nearest' })}
          role="listbox"
          aria-label="Suggestions"
          className="menu-rows absolute z-50 mt-1 max-h-60 max-md:max-h-40 w-full origin-top animate-menu-in overflow-y-auto rounded-lg border-2 border-outline bg-popover p-1 text-popover-foreground shadow-hard"
        >
          <MenuHighlight />
          {items.map((v, i) => (
            <li
              key={v}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input keeps its focus, so its blur does not close the list first
              onMouseDown={(e) => {
                e.preventDefault()
                pick(v)
              }}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'relative cursor-pointer truncate rounded-md px-2 py-1 text-[13px] transition-colors duration-200',
                i === active && 'text-primary-foreground',
              )}
            >
              {v}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
