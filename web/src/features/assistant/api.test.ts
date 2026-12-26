import { vi } from 'vitest'

import { serverUrlStore } from '@/lib/connection'

import { deleteConversation } from './api'

// The API client captures fetch when it is created, so stub it before the first call.
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

afterEach(() => fetchMock.mockReset())

describe('deleteConversation', () => {
  it('treats 204 No Content as success', async () => {
    serverUrlStore.set('https://krill.test')
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    await expect(deleteConversation(7)).resolves.toBeUndefined()
    const req = fetchMock.mock.calls[0][0] as unknown as Request
    expect(req.method).toBe('DELETE')
    expect(req.url).toBe('https://krill.test/api/assistant/conversations/7')
  })

  it('still reports a failed delete', async () => {
    serverUrlStore.set('https://krill.test')
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: 'Conversation not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    await expect(deleteConversation(7)).rejects.toThrow('Conversation not found')
  })
})
