import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Undo2 } from 'lucide-react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { undoChange, undoJob, type ChangeSet } from '@/features/library/api'
import { jobToast, undone } from '@/features/plans/apply-toast'

const SOURCES: Record<string, string> = {
  user: 'Edited',
  undo: 'Undo',
  system: 'Krill',
  batch: 'Batch edit',
  import: 'Import',
  assistant: 'Assistant',
}

const show = (v: string[] | null | undefined) => (v && v.length ? v.join('; ') : '(empty)')

/** Queries that show tags or history; refreshed after any write or undo. */
export function useRefreshAfterWrite() {
  const qc = useQueryClient()
  return () => {
    for (const key of [
      'track',
      'track-history',
      'history',
      'album',
      'album-flags',
      'albums',
      'artist',
      'artists',
      'track-query',
    ]) {
      void qc.invalidateQueries({ queryKey: [key] })
    }
  }
}

export function HistoryList({ items, showTrack = false }: { items: ChangeSet[]; showTrack?: boolean }) {
  const qc = useQueryClient()
  const undo = useMutation({
    mutationFn: (target: { changeSet?: number; job?: number }) =>
      jobToast(
        qc,
        'Undoing',
        () => (target.job ? undoJob(target.job) : undoChange(target.changeSet ?? 0)),
        undone,
      ),
  })

  // A job that changed several files (batch edits, imports) can be undone in one go.
  const perJob = new Map<number, number>()
  for (const s of items)
    if (s.job_id && !s.undone_by_id && !s.gone) perJob.set(s.job_id, (perJob.get(s.job_id) ?? 0) + 1)

  if (!items.length) return <p className="text-muted-foreground">No changes yet.</p>
  return (
    <ol className="flex flex-col gap-3">
      {items.map((s) => (
        <li key={s.id} className="rounded-lg border-2 border-outline bg-surface-raised p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[13px] text-muted-foreground">
                <span className="font-semibold text-foreground">{SOURCES[s.source] ?? s.source}</span>
                {' · '}
                {new Date(s.created_at).toLocaleString()}
                {!s.file_written && ' · in Krill only'}
              </p>
              {showTrack && (
                <Link to={`/tracks/${s.track_id}`} className="block truncate font-medium hover:underline">
                  {s.track_title ?? s.track_file}
                </Link>
              )}
            </div>
            <div className="flex gap-2">
              {s.job_id && (perJob.get(s.job_id) ?? 0) > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={undo.isPending}
                  onClick={() => undo.mutate({ job: s.job_id ?? 0 })}
                >
                  Undo whole job
                </Button>
              )}
              {s.undone_by_id ? (
                <span className="rounded-full border-2 border-outline px-2 py-0.5 text-[12px] font-semibold text-muted-foreground">
                  Undone
                </span>
              ) : s.gone ? (
                <span className="rounded-full border-2 border-outline px-2 py-0.5 text-[12px] font-semibold text-muted-foreground">
                  Deleted for good
                </span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={undo.isPending}
                  onClick={() => undo.mutate({ changeSet: s.id })}
                  aria-label={`Undo this change from ${new Date(s.created_at).toLocaleString()}`}
                >
                  <Undo2 aria-hidden="true" /> Undo
                </Button>
              )}
            </div>
          </div>
          <dl className="mt-2 grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 gap-y-1 text-[13px]">
            {s.changes.map((c) => (
              <div key={c.field} className="contents">
                <dt className="font-mono text-muted-foreground">{c.field}</dt>
                <dd className="min-w-0 break-words">
                  <span className="text-muted-foreground line-through decoration-1">{show(c.old_value)}</span>
                  {' → '}
                  <span className="font-medium">{show(c.new_value)}</span>
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ol>
  )
}
