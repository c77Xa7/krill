import { useSyncExternalStore } from 'react'

import {
  createConversation,
  getConversation,
  sendMessage,
  type AssistantAction,
  type AssistantEvent,
} from '@/features/assistant/api'
import { onOtherProfile } from '@/lib/profile'

/** One line of the chat as the UI shows it. */
export type ChatItem =
  /** Its pictures: data URLs of ones just sent, ids of ones on the server. */
  | { kind: 'user'; text: string; pictures?: (string | number)[] }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; name: string; done: boolean; summary?: string; error?: boolean }
  | { kind: 'note'; text: string }
  | { kind: 'error'; text: string }

export interface AssistantState {
  conversationId: number | null
  items: ChatItem[]
  busy: boolean
  cost: number | null
}

let state: AssistantState = { conversationId: null, items: [], busy: false, cost: null }
const listeners = new Set<() => void>()
let abort: AbortController | null = null

function set(patch: Partial<AssistantState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const getAssistantState = (): AssistantState => state

export function useAssistant(): AssistantState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
    () => state,
  )
}

/** Where the UI runs what the assistant asks for (navigate, play...). Set by the panel. */
let actionRunner: ((a: AssistantAction) => void) | null = null
let onChanged: (() => void) | null = null
export function setAssistantHooks(run: (a: AssistantAction) => void, changed: () => void) {
  actionRunner = run
  onChanged = changed
}

onOtherProfile(() => void openConversation(null))

export async function openConversation(id: number | null) {
  abort?.abort()
  if (id === null) {
    set({ conversationId: null, items: [], busy: false, cost: null })
    return
  }
  set({ conversationId: id, items: [], busy: false })
  const c = await getConversation(id)
  if (state.conversationId !== id) return
  const items: ChatItem[] = c.messages.map((m) =>
    m.role === 'tool'
      ? { kind: 'tool', id: String(m.id), name: m.tool ?? '', done: true, summary: m.summary ?? undefined }
      : m.role === 'user'
        ? { kind: 'user', text: m.content ?? '', pictures: m.images }
        : { kind: 'assistant', text: m.content ?? '' },
  )
  set({ items, cost: c.cost })
}

function apply(e: AssistantEvent) {
  const items = [...state.items]
  const last = items[items.length - 1]
  switch (e.type) {
    case 'text':
      if (last?.kind === 'assistant') items[items.length - 1] = { ...last, text: last.text + e.delta }
      else items.push({ kind: 'assistant', text: e.delta })
      break
    case 'tool': {
      const i = items.findIndex((x) => x.kind === 'tool' && x.id === e.id)
      const item: ChatItem = {
        kind: 'tool',
        id: e.id,
        name: e.name,
        done: e.status === 'done',
        summary: e.summary,
        error: e.error,
      }
      if (i >= 0) items[i] = item
      else items.push(item)
      break
    }
    case 'action':
      actionRunner?.(e.action)
      break
    case 'proposal':
    case 'app_proposal':
      onChanged?.()
      break
    case 'app_change':
      items.push({ kind: 'note', text: `Done: ${e.title}` })
      onChanged?.()
      break
    case 'lookup':
      items.push({
        kind: 'note',
        text: 'MusicBrainz lookup started. Its proposal will appear in History, waiting for review.',
      })
      break
    case 'usage':
      set({ cost: e.cost })
      return
    case 'error':
      items.push({ kind: 'error', text: e.message })
      break
    default:
      return
  }
  set({ items })
}

/** Send a message, starting a conversation if there is none. */
export async function ask(text: string, pictures: string[] = []) {
  if (state.busy || !(text.trim() || pictures.length)) return
  let id = state.conversationId
  if (id === null) {
    id = (await createConversation()).id
    set({ conversationId: id, items: [], cost: 0 })
  }
  abort = new AbortController()
  set({ busy: true, items: [...state.items, { kind: 'user', text, pictures }] })
  try {
    await sendMessage(id, text, apply, abort.signal, pictures)
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'AbortError')) {
      set({ items: [...state.items, { kind: 'error', text: e instanceof Error ? e.message : String(e) }] })
    }
  } finally {
    set({ busy: false })
    onChanged?.()
  }
}

export function stop() {
  abort?.abort()
}
