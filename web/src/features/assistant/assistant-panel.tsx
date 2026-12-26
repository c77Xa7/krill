import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bot,
  Check,
  Eye,
  ImagePlus,
  Loader2,
  Plus,
  Send,
  Square,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { HistoryMenu } from '@/features/assistant/history-menu'
import { ModelPicker, useModels } from '@/features/assistant/model-picker'
import { ChatPicture, MAX_PICTURES, PictureRow, shrink } from '@/features/assistant/pictures'
import {
  approveAppProposal,
  getAssistantSettings,
  getPending,
  rejectAppProposal,
  type AssistantAction,
  type Proposal,
} from '@/features/assistant/api'
import {
  ask,
  openConversation,
  setAssistantHooks,
  stop,
  useAssistant,
  type ChatItem,
} from '@/features/assistant/store'
import { playable, player } from '@/features/player'
import { rejectPlan } from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { planDialog } from '@/features/plans/store'
import { focusedTrack } from '@/lib/selection'
import { cn } from '@/lib/utils'

export const usePending = () =>
  useQuery({ queryKey: ['assistant-pending'], queryFn: getPending, refetchInterval: 60_000 })

const money = (n: number | null) => (n == null ? '' : n < 0.01 ? `<$0.01` : `$${n.toFixed(n < 1 ? 3 : 2)}`)

/** The Assistant tab (T7.5): chat with streamed replies, tool activity and proposal cards. */
export function AssistantPanel() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const s = useAssistant()
  const settings = useQuery({ queryKey: ['assistant-settings'], queryFn: getAssistantSettings })
  const pending = usePending()
  const [text, setText] = useState('')
  const [pictures, setPictures] = useState<string[]>([])
  const files = useRef<HTMLInputElement | null>(null)
  const logRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setAssistantHooks(
      (a: AssistantAction) => {
        if (a.kind === 'navigate') navigate(a.path)
        else if (a.kind === 'show_tracks')
          navigate(`/tracks?view=${encodeURIComponent(JSON.stringify({ query: a.query }))}`)
        else if (a.kind === 'select')
          navigate(`/tracks?view=${encodeURIComponent(JSON.stringify({ select: a.track_ids }))}`)
        else if (a.kind === 'focus') focusedTrack.set(a.track_id)
        else if (a.kind === 'play') {
          const tracks = a.tracks.map(playable)
          if (a.mode === 'play') void player.playTracks(tracks)
          else if (a.mode === 'next') player.playNext(tracks)
          else player.add(tracks)
        }
      },
      () => {
        void qc.invalidateQueries({ queryKey: ['assistant-pending'] })
        void qc.invalidateQueries({ queryKey: ['assistant-conversations'] })
        void qc.invalidateQueries({ queryKey: ['playlists'] })
        void qc.invalidateQueries({ queryKey: ['plans'] })
      },
    )
  }, [navigate, qc])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [s.items])

  const models = useModels(!!settings.data?.configured).data
  const model = models?.find((m) => m.id === settings.data?.model)
  const blind = pictures.length > 0 && model?.vision === false

  async function attach(files: Iterable<File>) {
    const picked = [...files]
    const room = MAX_PICTURES - pictures.length
    if (picked.length > room) toast.warning(`A message can have ${MAX_PICTURES} pictures at most.`)
    try {
      const added = await Promise.all(picked.slice(0, room).map(shrink))
      setPictures((now) => [...now, ...added].slice(0, MAX_PICTURES))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  function onPaste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void attach(files)
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const t = text.trim()
    if (s.busy || blind || !(t || pictures.length)) return
    setText('')
    setPictures([])
    void ask(t, pictures)
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      onSubmit(e)
    }
  }

  if (settings.isPending) return <p className="text-muted-foreground">Loading…</p>
  if (!settings.data?.configured || !settings.data.model) {
    return (
      <div className="flex flex-col gap-3">
        <p>
          The assistant helps you find music and plan tidy-ups. It never changes a file without your approval.
        </p>
        <p className="text-muted-foreground">
          {settings.data?.configured ? 'Choose a model' : 'Add an OpenRouter API key and choose a model'} in
          Settings to start.
        </p>
        <div>
          <Button asChild variant="outline" size="sm">
            <Link to="/settings#assistant">Open Settings</Link>
          </Button>
        </div>
      </div>
    )
  }

  const mine = (pending.data?.proposals ?? []).filter(
    (p) => s.conversationId === null || p.conversation_id === s.conversationId,
  )

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex items-center gap-1">
        <HistoryMenu />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="New conversation"
          title="New conversation"
          onClick={() => void openConversation(null)}
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>

      <div
        ref={logRef}
        role="log"
        aria-label="Assistant conversation"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {s.items.length === 0 ? (
          <div className="flex flex-col gap-2 text-muted-foreground">
            <p>Ask about your library, for example:</p>
            <ul className="list-disc pl-5 text-[13px]">
              <li>Which albums are missing a year?</li>
              <li>Standardise the spellings of my genres.</li>
              <li>Play something I haven’t heard in a while.</li>
            </ul>
          </div>
        ) : (
          <ol className="flex flex-col gap-2">
            {s.items.map((item, i) => (
              <ChatLine key={i} item={item} />
            ))}
            {s.busy && s.items[s.items.length - 1]?.kind === 'user' && (
              <li className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Thinking…
              </li>
            )}
          </ol>
        )}
      </div>

      {mine.length > 0 && (
        <section aria-label="Waiting for your approval" className="flex flex-col gap-2">
          {mine.map((p) => (
            <ProposalCard key={`${p.kind}${p.id}`} p={p} />
          ))}
        </section>
      )}

      <form onSubmit={onSubmit} className="flex flex-col gap-1.5">
        {pictures.length > 0 && (
          <PictureRow pictures={pictures} onRemove={(i) => setPictures(pictures.filter((_, j) => j !== i))} />
        )}
        {blind && (
          <p
            role="alert"
            className="rounded-md border-2 border-outline bg-warning px-2 py-1 text-[13px] font-medium text-warning-foreground"
          >
            {model?.name} cannot see pictures. Choose a model marked “Sees pictures”, or take them out.
          </p>
        )}
        <label htmlFor="assistant-input" className="sr-only">
          Message the assistant
        </label>
        <textarea
          id="assistant-input"
          data-in-place=""
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={onPaste}
          maxLength={4000}
          placeholder="Ask the assistant…"
          className="w-full resize-none rounded-md border-2 border-outline bg-surface-raised px-2.5 py-1.5 text-sm"
        />
        <div className="flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <input
              ref={files}
              type="file"
              accept="image/*"
              multiple
              hidden
              aria-label="Pictures"
              onChange={(e) => {
                void attach(e.target.files ?? [])
                e.target.value = '' // the same one can be picked again
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Add pictures"
              className="shrink-0"
              title="Add pictures, or paste one into the message"
              disabled={pictures.length >= MAX_PICTURES}
              onClick={() => files.current?.click()}
            >
              <ImagePlus aria-hidden="true" />
            </Button>
            <ModelPicker className="max-w-48" />
          </div>
          {s.busy ? (
            <Button type="button" size="sm" variant="outline" onClick={stop}>
              <Square aria-hidden="true" /> Stop
            </Button>
          ) : (
            <Button
              type="submit"
              size="sm"
              className="shrink-0"
              disabled={blind || !(text.trim() || pictures.length)}
            >
              <Send aria-hidden="true" /> Send
            </Button>
          )}
        </div>
        {s.cost != null && s.conversationId != null && (
          <p className="text-[12px] text-muted-foreground" title="Estimated cost of this conversation">
            Cost {money(s.cost)}
          </p>
        )}
      </form>
    </div>
  )
}

function ChatLine({ item }: { item: ChatItem }) {
  if (item.kind === 'user')
    return (
      <li className="ml-6 self-end rounded-lg border-2 border-outline bg-primary px-2.5 py-1.5 whitespace-pre-wrap text-primary-foreground">
        {!!item.pictures?.length && (
          <span className="flex flex-wrap gap-1.5 not-last:mb-1.5">
            {item.pictures.map((p, i) => (
              <ChatPicture key={i} picture={p} />
            ))}
          </span>
        )}
        {item.text && <span>{item.text}</span>}
      </li>
    )
  if (item.kind === 'assistant')
    return (
      <li className="flex gap-2 whitespace-pre-wrap">
        <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Assistant" />
        <span className="min-w-0">{item.text}</span>
      </li>
    )
  if (item.kind === 'tool')
    return (
      <li
        className={cn(
          'flex items-center gap-2 text-[12px] text-muted-foreground',
          item.error && 'text-foreground',
        )}
      >
        {item.done ? (
          item.error ? (
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Wrench className="size-3.5 shrink-0" aria-hidden="true" />
          )
        ) : (
          <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        )}
        <span className="truncate">{item.summary ?? item.name}</span>
      </li>
    )
  if (item.kind === 'note') return <li className="text-[13px] text-muted-foreground">{item.text}</li>
  return (
    <li role="alert" className="rounded-md border-2 border-outline px-2 py-1 text-[13px]">
      {item.text}
    </li>
  )
}

function ProposalCard({ p }: { p: Proposal }) {
  const qc = useQueryClient()
  const done = (msg?: string) => {
    if (msg) toast.success(msg)
    void qc.invalidateQueries({ queryKey: ['assistant-pending'] })
    void qc.invalidateQueries({ queryKey: ['plans'] })
    void qc.invalidateQueries({ queryKey: ['playlists'] })
    void qc.invalidateQueries({ queryKey: ['track-query'] })
    void qc.invalidateQueries({ queryKey: ['user-settings'] }) // an issue flag rule
  }
  const approve = useMutation({
    // The user's own Approve (CLAUDE.md rule 11); a plan then applies with the shared toast.
    mutationFn: async (): Promise<void> => {
      if (p.kind === 'app') await approveAppProposal(p.id)
      else await applyInBackground(qc, p.id, p.title)
    },
    onSuccess: () => done(p.kind === 'app' ? 'Done' : undefined),
    onError: (e) => {
      toast.error(e.message)
      void qc.invalidateQueries({ queryKey: ['assistant-pending'] })
    },
  })
  const reject = useMutation({
    mutationFn: async (): Promise<void> => {
      if (p.kind === 'app') await rejectAppProposal(p.id)
      else await rejectPlan(p.id)
    },
    onSuccess: () => done('Rejected'),
    onError: (e) => toast.error(e.message),
  })
  const busy = approve.isPending || reject.isPending
  return (
    <article
      aria-label={`Proposal: ${p.title}`}
      className="flex flex-col gap-2 rounded-lg border-2 border-outline bg-surface-raised p-2.5 shadow-hard-sm"
    >
      <p className="text-[13px]">
        <span className="font-semibold">Proposal</span> · {p.title}
      </p>
      <div className="button-row">
        {p.kind === 'plan' && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => planDialog.open({ kind: 'review', planId: p.id })}
          >
            <Eye aria-hidden="true" /> Review
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => approve.mutate()}>
          <Check aria-hidden="true" /> {approve.isPending ? 'Applying…' : 'Approve'}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => reject.mutate()}>
          <X aria-hidden="true" /> Reject
        </Button>
      </div>
    </article>
  )
}
