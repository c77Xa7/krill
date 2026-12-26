import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

import { idFilters } from '@/features/downloads/filter'
import { serverUrlStore, tokenStore } from '@/lib/connection'

import { flagQuery, useIssuesOnly } from './flags'

const own = (id: string, on: boolean) => ({ id, name: id, on, filter: { op: 'and' as const, rules: [] } })
const value = { rules: ['no_art'], fields: ['genre'], custom: [own('a', true), own('b', false)] }

it('looks for every rule that is on, or only the picked ones', () => {
  expect(flagQuery(value as never)).toEqual({
    rules: ['no_art'],
    fields: ['genre'],
    custom: [value.custom[0]],
  })
  expect(flagQuery(value as never, ['missing:albumartist', 'b'])).toEqual({
    rules: ['missing_tags'],
    fields: ['albumartist'],
    custom: [value.custom[1]],
  })
})

it('matches nothing while the issues are unknown, so Change cannot reach every track', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) =>
      (input as Request).url.endsWith('/api/me/settings')
        ? new Response('{}', { headers: { 'Content-Type': 'application/json' } })
        : new Response('{"detail":"Database is down"}', { status: 503 }),
    ),
  )
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useIssuesOnly('tracks'), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  const nothing = { op: 'and', rules: [{ op: 'or', rules: idFilters('album_id', [0]) }] }
  act(() => result.current.set(true))
  expect(result.current.add(null)).toEqual(nothing)
  await waitFor(() => expect(result.current.error).toBeTruthy())
  expect(result.current.add(null)).toEqual(nothing)
  act(() => result.current.set(false))
  expect(result.current.add(null)).toBeNull()
})
