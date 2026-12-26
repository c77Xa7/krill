import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  getAssistantSettings,
  listModels,
  patchAssistantSettings,
  type ModelOut,
} from '@/features/assistant/api'
import { cn } from '@/lib/utils'

export const isFree = (m: ModelOut) => m.prompt_price === 0 && m.completion_price === 0

const dollars = (n: number | null) => (n == null ? '?' : `$${n === 0 ? 0 : +n.toPrecision(3)}`)

/** "In $3 · Out $15 per M tokens", from OpenRouter's prices (US dollars per million tokens). */
export const priceLabel = (m: ModelOut) =>
  m.prompt_price == null && m.completion_price == null
    ? 'Price unknown'
    : `In ${dollars(m.prompt_price)} · Out ${dollars(m.completion_price)} per M tokens`

function PriceTag({ m }: { m: ModelOut }) {
  if (m.prompt_price == null && m.completion_price == null) return null
  return isFree(m) ? <Badge>Free</Badge> : <Badge variant="outline">Paid</Badge>
}

export const useModels = (enabled: boolean) =>
  useQuery({ queryKey: ['assistant-models'], queryFn: listModels, enabled, staleTime: 3600_000 })

/**
 * The OpenRouter model, searchable, each with a Free or Paid tag and its price in and out. Used in
 * Settings and in the assistant panel; both save the same setting (the key never leaves the server).
 */
export function ModelPicker({ id, className }: { id?: string; className?: string }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['assistant-settings'], queryFn: getAssistantSettings })
  const models = useModels(!!settings.data?.configured)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const save = useMutation({
    mutationFn: (model: string) => patchAssistantSettings({ model }),
    onSuccess: (s) => qc.setQueryData(['assistant-settings'], s),
    onError: (e) => toast.error(e.message),
  })

  const chosen = settings.data?.model ?? null
  const current = models.data?.find((m) => m.id === chosen)
  const needle = q.trim().toLowerCase()
  const shown = (models.data ?? []).filter(
    (m) => !needle || m.name.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle),
  )

  function pick(m: ModelOut) {
    if (m.id !== chosen) save.mutate(m.id)
    setOpen(false)
    setQ('')
  }
  function onSearch(e: FormEvent) {
    e.preventDefault()
    if (shown[0]) pick(shown[0])
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          size="sm"
          disabled={!settings.data?.configured}
          title={current ? `${current.name} · ${priceLabel(current)}` : (chosen ?? undefined)}
          className={cn('max-w-full min-w-0 justify-start', className)}
        >
          <span className="sr-only">Model: </span>
          <span className="min-w-0 truncate">{current?.name ?? chosen ?? 'Choose a model'}</span>
          {current && <PriceTag m={current} />}
          <ChevronDown className="ml-auto opacity-70" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 p-2">
        <form onSubmit={onSearch}>
          <Input
            size="sm"
            autoFocus
            data-in-place=""
            aria-label="Search models"
            placeholder="Search models"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </form>
        {models.isPending && <p className="px-2 text-[13px] text-muted-foreground">Loading models…</p>}
        {models.isError && <p className="px-2 text-[13px]">{models.error.message}</p>}
        {models.data && shown.length === 0 && (
          <p className="px-2 text-[13px] text-muted-foreground">No model matches.</p>
        )}
        <ul aria-label="Models" className="flex max-h-72 flex-col overflow-y-auto">
          {shown.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                aria-current={m.id === chosen ? 'true' : undefined}
                onClick={() => pick(m)}
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent"
              >
                <Check
                  className={cn('mt-0.5 size-4 shrink-0', m.id !== chosen && 'invisible')}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 truncate text-[13px] font-semibold">{m.name}</span>
                    <PriceTag m={m} />
                  </span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground">
                    {[
                      priceLabel(m),
                      m.context_length ? `${Math.round(m.context_length / 1000)}k context` : '',
                      m.vision ? 'Sees pictures' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="px-2 text-[12px] text-muted-foreground">
          Only models that support tool calling are listed.
        </p>
      </PopoverContent>
    </Popover>
  )
}
