import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AssistantEvent } from '@/features/assistant/api'

const events: AssistantEvent[] = [
  { type: 'start', conversation_id: 7, message_id: 1 },
  { type: 'tool', id: 'c1', name: 'list_albums', kind: 'read', status: 'running' },
  {
    type: 'tool',
    id: 'c1',
    name: 'list_albums',
    kind: 'read',
    status: 'done',
    summary: 'Listed albums: 2 found',
  },
  { type: 'action', action: { kind: 'navigate', path: '/albums' } },
  { type: 'proposal', plan_id: 3, title: 'Genre', items: 2 },
  { type: 'text', delta: 'Two ' },
  { type: 'text', delta: 'albums.' },
  { type: 'usage', prompt_tokens: 10, completion_tokens: 2, cost: 0.002 },
  { type: 'done' },
]

vi.mock('@/features/assistant/api', () => ({
  createConversation: vi.fn(async () => ({ id: 7 })),
  getConversation: vi.fn(),
  sendMessage: vi.fn(async (_id: number, _text: string, onEvent: (e: AssistantEvent) => void) => {
    events.forEach(onEvent)
  }),
}))

describe('assistant store', () => {
  beforeEach(() => vi.resetModules())

  it('turns streamed events into chat lines, runs actions and reports proposals', async () => {
    const store = await import('@/features/assistant/store')
    const run = vi.fn()
    const changed = vi.fn()
    store.setAssistantHooks(run, changed)
    await store.ask('Which albums?')
    const s = store.getAssistantState()
    expect(s.conversationId).toBe(7)
    expect(s.busy).toBe(false)
    expect(s.cost).toBe(0.002)
    expect(s.items).toEqual([
      { kind: 'user', text: 'Which albums?', pictures: [] },
      {
        kind: 'tool',
        id: 'c1',
        name: 'list_albums',
        done: true,
        summary: 'Listed albums: 2 found',
        error: undefined,
      },
      { kind: 'assistant', text: 'Two albums.' },
    ])
    expect(run).toHaveBeenCalledWith({ kind: 'navigate', path: '/albums' })
    expect(changed).toHaveBeenCalled()
  })
})
