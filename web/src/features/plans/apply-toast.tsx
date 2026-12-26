import type { QueryClient } from '@tanstack/react-query'
import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { toast, type Progress, type ToastOptions } from '@/lib/toast'

import { cancelJob, undoJob, waitForJob, type Job } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { approvePlan, getPlan, undoPlan, type Plan } from '@/features/plans/api'

const position = 'bottom-right' as const

/** Queries showing what a plan can change: tags, covers (cached forever until told), albums,
 * artists, folders, and mixes and stations (their genres are spelt as the library's). Applying or undoing a plan refreshes them all. */
const LIBRARY_KEYS = new Set(['album', 'album-flags', 'album-tags', 'albums', 'art', 'artist', 'artists', 'folder', 'health-report', 'history', 'labels', 'library-tags', 'lyrics', 'mixes', 'playlist', 'playlists', 'quick-search', 'radio', 'track', 'track-history', 'track-query', 'vocab']) // prettier-ignore
export const invalidateLibrary = (qc: QueryClient) =>
  qc.invalidateQueries({ predicate: (q) => LIBRARY_KEYS.has(String(q.queryKey[0])) })

/** Seconds left at the pace so far: the time per item done since the first count seen. */
export function secondsLeft(first: { at: number; done: number }, now: number, p: Progress): number | null {
  const done = p.done - first.done
  if (done <= 0 || p.done >= p.total) return null
  return Math.ceil((((now - first.at) / done) * (p.total - p.done)) / 1000)
}

/** "40 s", "3 min", "1 h 5 min". */
export function duration(s: number): string {
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`
}

/** How far a job that changes files has got: a bar, how many are done and left, the percentage
 * and when it should finish; or what it waits for. */
export function ApplyProgress({
  progress,
  waiting = 'Starting…',
  eta = null,
  onCancel,
  cancelling = false,
}: {
  progress: Progress | null
  /** What it says while there is no progress (waitingText). */
  waiting?: string
  /** Seconds left, and the time (epoch ms) it should finish. */
  eta?: { seconds: number; at: number } | null
  onCancel?: () => void
  cancelling?: boolean
}) {
  const pct = progress ? Math.round((progress.done / progress.total) * 100) : 0
  const at = eta && new Date(eta.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="flex min-w-48 flex-1 flex-col gap-1 text-[13px]">
      <div
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-3 overflow-hidden rounded-full border-2 border-outline bg-surface"
      >
        <div className="h-full bg-primary transition-[width]" style={{ width: `${Math.max(pct, 2)}%` }} />
      </div>
      <span className="tabular-nums" aria-live="polite">
        {progress
          ? `${progress.done.toLocaleString()} done, ${(progress.total - progress.done).toLocaleString()} left · ${pct}%` +
            (eta ? ` · about ${duration(eta.seconds)} left (${at})` : '')
          : waiting}
      </span>
      {onCancel && (
        <Button
          variant="outline"
          size="sm"
          className="mt-1 self-start"
          disabled={cancelling}
          onClick={onCancel}
        >
          {cancelling ? 'Stopping…' : 'Cancel'}
        </Button>
      )}
    </div>
  )
}

const DRIVE_MS = 3000

/** What a job with no progress yet waits for: another file change (one runs at a time), a library
 * scan that is about to pause for it, or, once it has run a while, the music drive (a sleeping disk
 * takes seconds to spin up). */
export function waitingText(job: Pick<Job, 'status' | 'waiting_for'>, runningMs: number): string {
  if (job.waiting_for === 'change') return 'Waiting for another change to finish…'
  if (job.waiting_for === 'scan') return 'Pausing the library scan…'
  return job.status === 'running' && runningMs > DRIVE_MS ? 'Waiting for the music drive…' : 'Starting…'
}

let jobToasts = 0

type Outcome = {
  message: string
  warning?: string
  undo?: () => Promise<{ id: number }>
  /** Opens the plan the job made, for the user to look through. */
  review?: () => void
}

/** Every job that changes files, and a library scan, shows the same toast at the bottom right (PROJECT.md decision
 * 129): the job's progress while the user carries on, then the outcome, with Undo when there is
 * one. `start` begins the job; `finish` reads the finished job into the toast's outcome. */
export async function jobToast(
  qc: QueryClient,
  what: string,
  start: () => Promise<{ id: number }>,
  finish: (job: Job) => Promise<Outcome> | Outcome,
  /** Whether what a stopped job already did can be undone. */
  undoable: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const toastId = `job-${++jobToasts}`
  let last: Job | null = null // as last polled
  let cancelling = false
  let bar: Omit<ComponentProps<typeof ApplyProgress>, 'onCancel' | 'cancelling'> = { progress: null }
  const cancel = () => {
    if (!last) return
    cancelling = true
    show(bar)
    // It has just finished: its outcome is about to show.
    cancelJob(last.id).catch(() => undefined)
  }
  const show = (next: typeof bar) => {
    bar = next
    toast.loading(what, {
      id: toastId,
      position,
      duration: Infinity,
      progress: next.progress,
      description: <ApplyProgress {...next} onCancel={last ? cancel : undefined} cancelling={cancelling} />,
    })
  }
  show(bar)
  let first: { at: number; done: number } | null = null
  let running: number | null = null // since when
  try {
    const job = await waitForJob((await start()).id, 300, (j) => {
      const now = Date.now()
      last = j
      if (j.status !== 'running' && j.status !== 'queued') return
      if (j.status === 'running') running ??= now
      const p = j.progress as { done?: number; total?: number } | null | undefined
      if (!p?.total) return show({ progress: null, waiting: waitingText(j, running ? now - running : 0) })
      const progress = { done: p.done ?? 0, total: p.total }
      first ??= { at: now, done: progress.done }
      const seconds = secondsLeft(first, now, progress)
      show({ progress, eta: seconds == null ? null : { seconds, at: now + seconds * 1000 } })
    })
    const out = await finish(job)
    void invalidateLibrary(qc)
    const opts: ToastOptions = {
      id: toastId,
      position,
      duration: out.review ? 20_000 : 8000,
      description: out.warning,
      action: out.review ? { label: 'Review', onClick: out.review } : undoAction(qc, what, out.undo),
    }
    if (out.warning) toast.warning(out.message, opts)
    else toast.success(out.message, opts)
    return true
  } catch (e) {
    void invalidateLibrary(qc)
    const opts: ToastOptions = { id: toastId, position, duration: 8000 }
    // Read as a whole: TypeScript takes `last` for still null, as it is set in a callback.
    const job = last as Job | null
    if (job?.status === 'cancelled') {
      // What it did before it stopped stays, and can be undone (an undo has no undo of its own, and
      // a scan changes no files).
      const done = ((job.progress as Partial<Progress> | null)?.done ?? 0) > 0
      const canUndo = done && !['undo', 'scan'].includes(job.type) && (await undoable().catch(() => true))
      toast.warning(`Stopped: ${what}`, {
        ...opts,
        description: done ? 'What was already done stays.' : 'Nothing was changed.',
        action: undoAction(qc, what, canUndo ? () => undoJob(job.id) : undefined),
      })
    } else toast.error((e as Error).message, opts)
    return false
  }
}

const undoAction = (qc: QueryClient, what: string, undo: Outcome['undo']): ToastOptions['action'] =>
  undo && { label: 'Undo', onClick: () => void jobToast(qc, `Undoing: ${what}`, undo, undone) }

/** The outcome of an undo job. */
export function undone(job: Job): Outcome {
  const failed = (job.result?.failed as unknown[] | number | undefined) ?? 0
  const n = Array.isArray(failed) ? failed.length : failed
  return n
    ? { message: 'Undone', warning: `${plural(n, 'change')} could not be undone.` }
    : { message: 'Undone. Every file is back as it was.' }
}

/** Write one track's tags (the tag editor, the details panel). */
export const writeTrackTags = (qc: QueryClient, title: string, start: () => Promise<{ id: number }>) =>
  jobToast(qc, `Saving ${title}`, start, (job) => ({
    message: `Saved ${title} to the file`,
    undo: () => undoJob(job.id),
  }))

/** The plans of one change to the whole library, one after another; it ends when one fails. */
export async function applyAllInBackground(qc: QueryClient, plans: Plan[], what: string) {
  void qc.invalidateQueries({ queryKey: ['plans'] })
  for (const [i, p] of plans.entries()) {
    const part = plans.length > 1 ? ` (part ${i + 1} of ${plans.length})` : ''
    if (!(await applyInBackground(qc, p.id, `${what}${part}`))) break
  }
}

/** Approve a stored plan and apply it in the background with the toast. Tag edits the user set up
 * in a Krill dialog come here straight from that dialog's Apply (decision 129); reviewed plans
 * come here from the review's Approve. The plan stays stored and logged, so History and Undo work. */
export function applyInBackground(qc: QueryClient, planId: number, what: string) {
  return jobToast(
    qc,
    what,
    async () => {
      const job = await approvePlan(planId)
      void qc.invalidateQueries({ queryKey: ['plans'] })
      return job
    },
    async () => {
      const next = await getPlan(planId)
      void qc.invalidateQueries({ queryKey: ['plans'] })
      void qc.invalidateQueries({ queryKey: ['plan', planId] })
      void qc.invalidateQueries({ queryKey: ['plan-items', planId] })
      const r = (next.result ?? {}) as Record<string, number>
      const applied = r.applied ?? 0
      const problems = (r.stale ?? 0) + (r.failed ?? 0)
      return {
        message: `${what}: ${plural(applied, 'change')} applied`,
        warning: problems ? `${plural(problems, 'item')} left alone: see History for why.` : undefined,
        // Files deleted for good (Krill's trash bypassed) cannot be brought back.
        undo: applied && !next.options.permanent ? () => undoPlan(planId) : undefined,
      }
    },
    async () => !(await getPlan(planId)).options.permanent,
  )
}
