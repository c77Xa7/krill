import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  deleteConversation,
  listConversations,
  updateConversation,
  type Conversation,
} from '@/features/assistant/api'
import { openConversation, useAssistant } from '@/features/assistant/store'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/** Past chats: open, rename, pin to the top or delete one. A name takes two lines at most, here and
 * on the button; the rest is cut off with "…". */
export function HistoryMenu() {
  const qc = useQueryClient()
  const { conversationId, busy } = useAssistant()
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState<number | null>(null)
  const list = useQuery({ queryKey: ['assistant-conversations'], queryFn: listConversations }).data ?? []
  const refresh = () => qc.invalidateQueries({ queryKey: ['assistant-conversations'] })
  const update = useMutation({
    mutationFn: ({ id, ...change }: { id: number; title?: string; pinned?: boolean }) =>
      updateConversation(id, change),
    onSuccess: () => {
      setRenaming(null)
      return refresh()
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: deleteConversation,
    onSuccess: (_, id) => {
      if (id === conversationId) void openConversation(null)
      void qc.invalidateQueries({ queryKey: ['assistant-pending'] })
      return refresh()
    },
    onError: (e) => toast.error(e.message),
  })
  const current = list.find((c) => c.id === conversationId)
  const parts = [
    { name: 'Pinned', items: list.filter((c) => c.pinned) },
    { name: 'Chats', items: list.filter((c) => !c.pinned) },
  ].filter((p) => p.items.length)

  const row = (c: Conversation) =>
    renaming === c.id ? (
      <RenameForm
        key={c.id}
        c={c}
        saving={update.isPending}
        onSave={(title) => update.mutate({ id: c.id, title })}
        onCancel={() => setRenaming(null)}
      />
    ) : (
      <li key={c.id} className="flex items-center gap-0.5 rounded-md hover:bg-accent">
        <button
          type="button"
          aria-current={c.id === conversationId ? 'true' : undefined}
          title={c.title}
          onClick={() => {
            setOpen(false)
            void openConversation(c.id)
          }}
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 text-left text-[13px]"
        >
          <Check
            className={cn('mt-0.5 size-4 shrink-0', c.id !== conversationId && 'invisible')}
            aria-hidden="true"
          />
          <span className="line-clamp-2 min-w-0 break-words">{c.title}</span>
        </button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`${c.pinned ? 'Unpin' : 'Pin'} “${c.title}”`}
          title={c.pinned ? 'Unpin' : 'Pin to the top'}
          disabled={update.isPending}
          onClick={() => update.mutate({ id: c.id, pinned: !c.pinned })}
        >
          {c.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Rename “${c.title}”`}
          title="Rename"
          onClick={() => setRenaming(c.id)}
        >
          <Pencil aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete “${c.title}”`}
          title="Delete"
          disabled={remove.isPending || (busy && c.id === conversationId)}
          onClick={() => remove.mutate(c.id)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </li>
    )

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        setRenaming(null)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          title={current?.title}
          className="h-auto min-h-8 min-w-0 flex-1 justify-start py-1 text-left whitespace-normal"
        >
          <span className="sr-only">Chats: </span>
          <span className="line-clamp-2 min-w-0 break-words">{current?.title ?? 'New conversation'}</span>
          <ChevronDown className="ml-auto shrink-0 opacity-70" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-2">
        {!list.length && <p className="px-2 text-[13px] text-muted-foreground">No chats yet.</p>}
        <div className="flex max-h-96 flex-col gap-2 overflow-y-auto">
          {parts.map((p) => (
            <section key={p.name} aria-label={p.name}>
              {parts.length > 1 && (
                <h3 className="px-2 pb-0.5 text-[12px] font-semibold text-muted-foreground">{p.name}</h3>
              )}
              <ul className="flex flex-col">{p.items.map(row)}</ul>
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function RenameForm({
  c,
  saving,
  onSave,
  onCancel,
}: {
  c: Conversation
  saving: boolean
  onSave: (title: string) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(c.title)
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (title.trim()) onSave(title.trim())
  }
  return (
    <li className="px-1 py-1">
      <form onSubmit={onSubmit} className="flex items-center gap-1.5">
        <Input
          size="sm"
          autoFocus
          data-in-place=""
          aria-label="Chat name"
          maxLength={200}
          value={title}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault() // the list stays open
            e.stopPropagation()
            onCancel()
          }}
        />
        <Button type="submit" size="sm" disabled={saving || !title.trim()}>
          Save
        </Button>
      </form>
    </li>
  )
}
