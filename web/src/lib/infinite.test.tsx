import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useFirstPageOnLeave } from './infinite'

const KEY = ['list']

it('keeps only the first page of a list once its page is left', async () => {
  const qc = new QueryClient()
  const { result, unmount } = renderHook(
    () => {
      useFirstPageOnLeave(KEY)
      return useInfiniteQuery({
        queryKey: KEY,
        queryFn: ({ pageParam }) => Promise.resolve(pageParam),
        initialPageParam: 0,
        getNextPageParam: (last: number) => last + 1,
      })
    },
    { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> },
  )
  await waitFor(() => expect(result.current.data?.pages).toEqual([0]))
  await act(() => result.current.fetchNextPage())
  await waitFor(() => expect(result.current.data?.pages).toEqual([0, 1]))
  unmount()
  await waitFor(() => expect(qc.getQueryData(KEY)).toEqual({ pages: [0], pageParams: [0] }))
})
