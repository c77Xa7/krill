import { hashKey, useQueryClient, type InfiniteData, type QueryKey } from '@tanstack/react-query'
import { useEffect } from 'react'

/** A paged list starts from its first page each time it is opened. Without this, coming back to a
 * list scrolled far down drew every item again and asked the server for every page of it, one after
 * the other. Pages open at the top, so nothing in view is lost; a grid under an item opened from it
 * is not left (kept-pages.tsx). */
export function useFirstPageOnLeave(queryKey: QueryKey) {
  const qc = useQueryClient()
  const hash = hashKey(queryKey)
  useEffect(
    () => () => {
      // Once the page is really gone: its observer leaves after this runs, or it came straight back.
      setTimeout(() => {
        const query = qc.getQueryCache().get<InfiniteData<unknown>>(hash)
        const data = query?.state.data
        if (!query || query.getObserversCount() || !data || data.pages.length < 2) return
        qc.setQueryData<InfiniteData<unknown>>(
          queryKey,
          { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
          { updatedAt: query.state.dataUpdatedAt },
        )
      }, 0)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the hash stands for the key
    [qc, hash],
  )
}
