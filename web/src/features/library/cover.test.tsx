import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { serverUrlStore } from '@/lib/connection'

import { Cover } from './cover'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function show(answer: (attempt: number, signal?: AbortSignal | null) => Promise<Response>) {
  // What a response gives here is Node's Blob, not jsdom's.
  vi.stubGlobal('Blob', (await new Response('').blob()).constructor)
  let attempt = 0
  const fetch = vi.fn<typeof globalThis.fetch>((_, init) => answer(++attempt, init?.signal))
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cover')
  serverUrlStore.set('https://krill.test')
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <Cover kind="album" id={1} />
    </QueryClientProvider>,
  )
  return { fetch, picture: () => container.querySelector('img') }
}
const jpeg = () => new Response('x', { headers: { 'Content-Type': 'image/jpeg' } })

it('asks again for a cover whose request was lost', async () => {
  const { picture } = await show(async (n) => {
    if (n === 1) throw new TypeError('Failed to fetch')
    return jpeg()
  })
  await waitFor(() => expect(picture()).not.toBeNull(), { timeout: 3000 })
})

it('gives up on a cover request that is never answered, and asks again', async () => {
  // The wait is over at once.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort())
  const { fetch, picture } = await show((n, signal) =>
    n === 1
      ? new Promise((_, reject) => {
          if (signal?.aborted) reject(new DOMException('', 'AbortError'))
        })
      : Promise.resolve(jpeg()),
  )
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2), { timeout: 3000 })
  await waitFor(() => expect(picture()).not.toBeNull())
})

it('does not ask again when the server says no', async () => {
  const { fetch, picture } = await show(async () => new Response('{}', { status: 404 }))
  await new Promise((r) => setTimeout(r, 1300))
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(picture()).toBeNull()
})
