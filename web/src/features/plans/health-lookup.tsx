import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { cancelJob, getJob } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { getHealthLookup, type LookupResult } from '@/features/plans/api'
import { ApplyProgress, secondsLeft } from '@/features/plans/apply-toast'
import { planDialog } from '@/features/plans/store'
import { toast } from '@/lib/toast'

/** The MusicBrainz lookup that is going on, on this device or another, or null. When it ends, the
 * report is read again and a toast says what came of it. */
export function useHealthLookup() {
  const qc = useQueryClient()
  const job = useQuery({
    queryKey: ['health-lookup'],
    queryFn: getHealthLookup,
    refetchInterval: (q) => (q.state.data ? 2000 : false),
  }).data
  const last = useRef<number | null>(null)
  useEffect(() => {
    if (job) last.current = job.id
    else if (job === null && last.current != null) {
      const id = last.current
      last.current = null
      void qc.invalidateQueries({ queryKey: ['health-report'] })
      void qc.invalidateQueries({ queryKey: ['album-flags'] })
      void qc.invalidateQueries({ queryKey: ['plans'] })
      getJob(id).then(
        (done) => {
          if (done.status === 'failed') return toast.error(done.error ?? 'The lookup failed.')
          const r = done.result as LookupResult | null | undefined
          if (!r) return
          const planId = r.plan_id
          const options = {
            description: r.note ?? (r.stopped ? 'Stopped. What it found so far is kept.' : undefined),
            duration: 20_000,
            action: planId
              ? { label: 'Review', onClick: () => planDialog.open({ kind: 'review', planId }) }
              : undefined,
          }
          const what = r.plan_id
            ? `MusicBrainz knows missing tags of ${plural(r.found, 'track')}`
            : `${r.checked.toLocaleString()} checked, ${r.found.toLocaleString()} found on MusicBrainz`
          if (r.note) toast.warning(what, options)
          else toast.success(what, options)
        },
        (e: Error) => toast.error(e.message),
      )
    }
  }, [job, qc])
  return job ?? null
}

/** How far the lookup has got, with a way to stop it. */
export function LookupProgress({ job }: { job: NonNullable<ReturnType<typeof useHealthLookup>> }) {
  const [stopping, setStopping] = useState(false)
  const p = job.progress as { done?: number; total?: number; found?: number } | null
  const progress = p?.total ? { done: p.done ?? 0, total: p.total } : null
  const [first, setFirst] = useState<{ at: number; done: number } | null>(null)
  const at = Date.parse(job.started_at ?? job.created_at)
  if (progress && !first) setFirst({ at, done: 0 })
  const now = useNow()
  const seconds = first && progress ? secondsLeft(first, now, progress) : null
  return (
    <div className="mb-6 flex flex-col gap-2 rounded-lg border-2 border-outline p-3">
      <p className="text-[13px] font-semibold">
        Looking up on MusicBrainz{p?.found ? `: ${p.found.toLocaleString()} found so far` : '…'}
      </p>
      <ApplyProgress
        progress={progress}
        eta={seconds == null ? null : { seconds, at: now + seconds * 1000 }}
        cancelling={stopping || job.cancel_requested}
        onCancel={() => {
          setStopping(true)
          cancelJob(job.id).catch((e: Error) => {
            setStopping(false)
            toast.error(e.message)
          })
        }}
      />
      <p className="text-[12px] text-muted-foreground">You can leave this page: it goes on by itself.</p>
    </div>
  )
}

function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 2000)
    return () => clearInterval(t)
  }, [])
  return now
}
