import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Disc3 } from 'lucide-react'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'

import { ApiError } from '@/features/auth/api'
import { fetchArt, type ArtKind, type TrackRow } from '@/features/library/api'
import { cn } from '@/lib/utils'

/** Album or track art, fetched with the bearer token and shown from an object URL. Without art it
 * shows the fallback (a disc icon unless given). */
export function Cover({
  kind,
  id,
  size = 256,
  className,
  fallback,
}: {
  kind: ArtKind
  id: number | null
  size?: 96 | 256 | 512
  className?: string
  fallback?: ReactNode
}) {
  const qc = useQueryClient()
  const art = useQuery<Blob>({
    queryKey: ['art', kind, id, size],
    // The signal drops the covers of a page that was left, so the next page's requests go first.
    queryFn: ({ signal }) => fetchArt(kind, id as number, size, signal),
    enabled: id !== null,
    staleTime: Infinity,
    // A request lost on the way is sent again; the server's own no is final.
    retry: (failed, e) => failed < 3 && !(e instanceof ApiError),
    // Another size of it, already here, until this one arrives: no blank square in between.
    placeholderData: () =>
      [512, 256, 96].map((s) => qc.getQueryData<Blob>(['art', kind, id, s])).find(Boolean),
  })
  const url = useMemo(() => (art.data ? URL.createObjectURL(art.data) : null), [art.data])
  // Let go a little later: React's development mode takes every effect down and up again once, and
  // the picture is still shown then.
  const leaving = useRef<{ url: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  useEffect(() => {
    if (!url) return
    if (leaving.current?.url === url) clearTimeout(leaving.current.timer)
    return () => {
      leaving.current = { url, timer: setTimeout(() => URL.revokeObjectURL(url), 1000) }
    }
  }, [url])

  return (
    <div
      className={cn(
        'relative aspect-square overflow-hidden rounded-sm border-2 border-outline bg-surface-raised',
        className,
      )}
    >
      {url ? (
        <img src={url} alt="" className="size-full object-cover" loading="lazy" decoding="async" />
      ) : (
        (fallback ?? (
          <Disc3 className="absolute inset-0 m-auto size-1/3 text-muted-foreground/50" aria-hidden="true" />
        ))
      )}
    </div>
  )
}

/** A track row's small artwork: its album's, so the rows of one album share one picture. */
export function TrackArt({
  track: t,
  className,
}: {
  track: Pick<TrackRow, 'id' | 'album_id' | 'has_art'>
  className?: string
}) {
  return (
    <Cover
      kind={t.album_id ? 'album' : 'track'}
      id={t.has_art ? (t.album_id ?? t.id) : null}
      size={96}
      className={cn('size-9 shrink-0', className)}
    />
  )
}
