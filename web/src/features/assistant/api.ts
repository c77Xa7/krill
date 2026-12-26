import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

export type AssistantSettings = Schemas['AssistantSettings']
export type ModelOut = Schemas['ModelOut']
export type Conversation = Schemas['ConversationOut']
export type ConversationDetail = Schemas['ConversationDetail']
export type Proposal = Schemas['ProposalOut']

const api = () => getClient()
const conv = (id: number) => ({ path: { conversation_id: id } })
const proposal = (id: number) => ({ path: { proposal_id: id } })

export const getAssistantSettings = () => call(api().GET('/api/assistant/settings'))
export const setKey = (apiKey: string) => call(api().PUT('/api/assistant/key', { body: { api_key: apiKey } }))
export const testKey = () => call(api().POST('/api/assistant/key/test'))
export const deleteKey = () => call(api().DELETE('/api/assistant/key'))
export const patchAssistantSettings = (body: Schemas['SettingsPatch']) =>
  call(api().PATCH('/api/assistant/settings', { body }))
export const listModels = () => call(api().GET('/api/assistant/models'))

export const listConversations = () => call(api().GET('/api/assistant/conversations'))
export const createConversation = () => call(api().POST('/api/assistant/conversations'))
export const getConversation = (id: number) =>
  call(api().GET('/api/assistant/conversations/{conversation_id}', { params: conv(id) }))
export const deleteConversation = (id: number) =>
  call(api().DELETE('/api/assistant/conversations/{conversation_id}', { params: conv(id) }))

export const updateConversation = (id: number, body: Schemas['ConversationPatch']) =>
  call(api().PATCH('/api/assistant/conversations/{conversation_id}', { params: conv(id), body }))

/** A picture sent in a chat, as a data URL. */
export async function getChatImage(id: number): Promise<string> {
  const blob = (await call(
    api().GET('/api/assistant/images/{image_id}', { params: { path: { image_id: id } }, parseAs: 'blob' }),
  )) as unknown as Blob
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('The picture could not be read.'))
    reader.readAsDataURL(blob)
  })
}

export const getPending = () => call(api().GET('/api/assistant/pending'))
export const approveAppProposal = (id: number) =>
  call(api().POST('/api/assistant/app-proposals/{proposal_id}/approve', { params: proposal(id) }))
export const rejectAppProposal = (id: number) =>
  call(api().POST('/api/assistant/app-proposals/{proposal_id}/reject', { params: proposal(id) }))

/** One server-sent event from the assistant's reply. */
export type AssistantEvent =
  | { type: 'start'; conversation_id: number; message_id: number }
  | { type: 'text'; delta: string }
  | {
      type: 'tool'
      id: string
      name: string
      kind: string
      status: 'running' | 'done'
      summary?: string
      error?: boolean
    }
  | { type: 'action'; action: AssistantAction }
  | { type: 'proposal'; plan_id: number; title: string; items: number }
  | { type: 'app_proposal'; id: number; title: string }
  | { type: 'app_change'; title: string }
  | { type: 'lookup'; job_id: number; album_id: number }
  | { type: 'usage'; prompt_tokens: number; completion_tokens: number; cost: number }
  | { type: 'error'; message: string }
  | { type: 'done' }

export type AssistantAction =
  | { kind: 'navigate'; path: string }
  | { kind: 'show_tracks'; query: unknown }
  | { kind: 'select'; track_ids: number[] }
  | { kind: 'focus'; track_id: number }
  | {
      kind: 'play'
      mode: 'play' | 'next' | 'queue'
      tracks: {
        id: number
        title: string | null
        file_name: string
        artist: string | null
        album: string | null
        album_id: number | null
        duration: number | null
        has_art: boolean
        format: string
      }[]
    }

/** Send a message, with pictures as data URLs, and call `onEvent` for each streamed event until `done`. */
export async function sendMessage(
  conversationId: number,
  text: string,
  onEvent: (e: AssistantEvent) => void,
  signal?: AbortSignal,
  pictures: string[] = [],
): Promise<void> {
  const { response } = await api().POST('/api/assistant/conversations/{conversation_id}/messages', {
    params: conv(conversationId),
    body: { text, images: pictures.map((p) => p.slice(p.indexOf(',') + 1)) },
    parseAs: 'stream',
    signal,
  })
  if (!response.ok || !response.body) {
    let message = `The assistant answered ${response.status}.`
    try {
      const body = (await response.json()) as { detail?: unknown }
      if (typeof body.detail === 'string') message = body.detail
    } catch {
      // not JSON
    }
    throw new ApiError(message, response.status)
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end: number
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)) as AssistantEvent)
      }
    }
  }
}
