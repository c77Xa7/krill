import { useInfiniteQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Notice } from '@/features/browse/parts'
import { listHistory } from '@/features/library/api'
import { PlansToReview } from '@/features/plans/plans-list'
import { HistoryList } from '@/features/tags/history-list'
import { BackToSettings } from '@/features/settings/section'
import { PageHeader } from '@/features/browse/parts'

/** Every change Krill made, newest first, with undo (T2.6). */
export function HistoryPage() {
  const pages = useInfiniteQuery({
    queryKey: ['history'],
    queryFn: ({ pageParam }) => listHistory(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  return (
    <>
      <PageHeader
        title="History"
        actions={<BackToSettings />}
        description="Changes waiting for your review, and every change to tags, ratings and statistics. Undo puts the previous values back."
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <PlansToReview />
        {pages.isPending && <Notice title="Loading…" />}
        {pages.isError && <Notice title="Couldn’t load the history">{pages.error.message}</Notice>}
        {pages.data && <HistoryList items={pages.data.pages.flatMap((p) => p.items)} showTrack />}
        {pages.hasNextPage && (
          <Button
            variant="outline"
            className="mt-4"
            onClick={() => void pages.fetchNextPage()}
            disabled={pages.isFetchingNextPage}
          >
            Load more
          </Button>
        )}
      </div>
    </>
  )
}
