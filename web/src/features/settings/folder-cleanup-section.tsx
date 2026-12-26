import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { cleanupFolders, getSettings, waitForJob } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { Section } from '@/features/settings/section'

type Found = {
  total: number
  files: number
  permanent: boolean
  folders: { root: string; path: string; files: number }[]
}

/** Remove folders that hold no audio from every library folder, by the rule the cleanup after
 * organising uses. A dry run lists them; the Remove button starts the real run. */
export function FolderCleanupSection() {
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const [found, setFound] = useState<Found | null>(null)
  const dryRun = useMutation({
    mutationFn: async () => (await waitForJob((await cleanupFolders(true)).id, 500)).result as Found,
    onSuccess: setFound,
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: async () => (await waitForJob((await cleanupFolders(false)).id, 500)).result,
    onSuccess: (r) => {
      const failed = (r?.failed as string[] | undefined)?.length ?? 0
      toast[failed ? 'warning' : 'success'](
        `Removed ${plural(Number(r?.removed ?? 0), 'folder')}${failed ? `, ${failed} could not be removed` : ''}.`,
      )
      setFound(null)
    },
    onError: (e) => toast.error(e.message),
  })
  const readOnly = settings.data?.read_only ?? true
  return (
    <Section
      title="Cleaning Up Folders"
      description="Remove folders in your library folders that hold no audio: empty ones, and ones left with only images, .nfo, .cue, .log and the like. The same rule as deleting the folder new files came from after organising."
    >
      <div className="flex flex-col gap-2">
        <div>
          <Button variant="outline" onClick={() => dryRun.mutate()} disabled={dryRun.isPending}>
            {dryRun.isPending ? 'Looking…' : 'Find folders to remove…'}
          </Button>
        </div>
        <p className="text-[13px] text-muted-foreground">
          Folders with hidden or system folders inside, or more than 200 leftover files, are kept.
        </p>
      </div>
      <Dialog open={found !== null} onOpenChange={(open) => !open && setFound(null)}>
        <DialogContent className="max-w-2xl">
          {found && (
            <>
              <DialogTitle>
                {found.total === 0 ? 'No Folders to Remove' : `Remove ${plural(found.total, 'Folder')}?`}
              </DialogTitle>
              <DialogDescription>
                {found.total === 0
                  ? 'Every folder in your library folders holds audio.'
                  : found.permanent
                    ? `Nothing has changed yet. ${plural(found.files, 'leftover file')} will be deleted for good: “Bypass Krill’s trash” is on.`
                    : `Nothing has changed yet. ${plural(found.files, 'leftover file')} will go to Krill’s trash folder on the server.`}
              </DialogDescription>
              {found.total > 0 && (
                <ul className="max-h-80 overflow-y-auto border-y-2 border-outline text-[13px]">
                  {found.folders.map((f) => (
                    <li
                      key={`${f.root}/${f.path}`}
                      className="flex justify-between gap-3 border-b border-outline/20 py-1.5"
                    >
                      <span className="min-w-0 truncate" title={`${f.root}/${f.path}`}>
                        {f.root}/{f.path}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {f.files ? plural(f.files, 'file') : 'empty'}
                      </span>
                    </li>
                  ))}
                  {found.total > found.folders.length && (
                    <li className="py-1.5 text-muted-foreground">
                      …and {found.total - found.folders.length} more
                    </li>
                  )}
                </ul>
              )}
              {found.total > 0 && readOnly && (
                <p className="text-[13px] text-muted-foreground">Turn read-only mode off to remove them.</p>
              )}
              <div className="flex justify-end gap-2">
                <DialogClose asChild>
                  <Button variant="outline">{found.total ? 'Cancel' : 'Close'}</Button>
                </DialogClose>
                {found.total > 0 && (
                  <Button
                    variant="destructive"
                    onClick={() => remove.mutate()}
                    disabled={remove.isPending || readOnly}
                  >
                    {remove.isPending ? 'Removing…' : `Remove ${plural(found.total, 'folder')}`}
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Section>
  )
}
