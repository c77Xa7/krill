import { useMutation, useQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getAlbum, getTrack, setAlbumRating, setPersonal, waitForJob } from '@/features/library/api'
import { starsText } from '@/features/library/format'
import { useRefreshAfterWrite } from '@/features/tags/history-list'
import { RatingControl } from '@/features/tags/rating'
import { motionOff } from '@/lib/motion'
import { toast } from '@/lib/toast'

export type RateTarget = { kind: 'album' | 'track'; id: number; title: string }

/** Rate… in an album's or track's menu. A star is the answer: it is saved and the dialog closes,
 * a track's as Settings stores ratings, an album's in Krill only (decision 167). */
export function RateDialog({ target, onClose }: { target: RateTarget; onClose: () => void }) {
  const { kind, id, title } = target
  const refresh = useRefreshAfterWrite()
  const album = useQuery({ queryKey: ['album', id], queryFn: () => getAlbum(id), enabled: kind === 'album' })
  const track = useQuery({ queryKey: ['track', id], queryFn: () => getTrack(id), enabled: kind === 'track' })
  const q = kind === 'album' ? album : track
  const value = (kind === 'album' ? album.data?.rating : track.data?.personal.rating) ?? null
  const save = useMutation({
    mutationFn: async (rating: number | null) => {
      if (kind === 'album') return void (await setAlbumRating(id, rating))
      const res = await setPersonal(id, { rating })
      if (res.job) await waitForJob(res.job.id)
      if (res.note) toast.info(res.note)
    },
    // A higher rating stays on screen while its stars pop.
    onMutate: (rating) =>
      (rating ?? 0) > (value ?? 0) && !motionOff() ? void setTimeout(onClose, 900) : onClose(),
    onSuccess: (_, rating) =>
      toast.success(rating ? `“${title}” rated ${starsText(rating)}` : `Rating of “${title}” cleared`),
    onError: (e) => toast.error(`Couldn’t save the rating: ${e.message}`),
    onSettled: refresh,
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogTitle>{kind === 'album' ? 'Rate Album' : 'Rate Track'}</DialogTitle>
        <DialogDescription className="break-words">{title}</DialogDescription>
        {q.isError ? (
          <p className="text-destructive">{q.error.message}</p>
        ) : (
          <div className="flex flex-col items-center gap-4 pb-2">
            <RatingControl
              large
              value={save.variables !== undefined ? save.variables : value}
              onChange={(r) => save.mutate(r)}
              disabled={q.isPending || save.isPending}
            />
            <Button variant="outline" size="sm" disabled={!value} onClick={() => save.mutate(null)}>
              Clear rating
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
