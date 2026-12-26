import { useQuery } from '@tanstack/react-query'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getSettings, getTrack } from '@/features/library/api'
import { TagForm } from '@/features/tags/track-page'
import { useSettled } from '@/lib/settled'

/** The full tag editor (M2's form) in a dialog. Saves through the safe writer like the page. */
export function TagEditorDialog({ trackId, onClose }: { trackId: number | null; onClose: () => void }) {
  const track = useQuery({
    queryKey: ['track', trackId],
    queryFn: () => getTrack(trackId ?? 0),
    enabled: trackId != null,
  })
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const t = track.data
  const ready = useSettled(
    trackId === null ? null : `track-${trackId}`,
    track.isPending || settings.isPending,
  )
  return (
    <Dialog open={ready} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl overflow-y-auto">
        <DialogTitle>Edit Tags</DialogTitle>
        <DialogDescription className="truncate font-mono text-[12px]">
          {t ? t.relative_path : 'Loading…'}
        </DialogDescription>
        {t && (
          <TagForm
            key={JSON.stringify(t.tags)}
            track={t}
            readOnly={settings.data?.read_only ?? true}
            onSaved={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
