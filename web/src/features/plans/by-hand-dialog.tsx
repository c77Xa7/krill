import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { memo, useCallback, useState, type KeyboardEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { LoadMore } from '@/features/browse/parts'
import { queryTracks, type TrackRow } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { plural } from '@/features/library/format'
import { createBatchPlan, type Finding, type Plan } from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { BatchForm, ReorganiseBox, useReorganise } from '@/features/plans/plan-dialogs'
import { TagInput } from '@/features/tags/tag-input'
import { fieldName } from '@/features/tidy/api'
import { toast } from '@/lib/toast'

const PAGE = 50

/** Health, a missing tag by hand: one batch edit for every track without it, or each track with a
 * box for its own value. Either way one stored plan, applied at once and undoable (decision 129). */
export function ByHandDialog({ finding, onClose }: { finding: Finding; onClose: () => void }) {
  const qc = useQueryClient()
  const field = String(finding.detail?.field)
  const name = fieldName(field)
  const [way, setWay] = useState<'batch' | 'each'>('batch')
  const [values, setValues] = useState<Record<number, string>>({})
  const typed = Object.values(values).some((v) => v.trim())
  function close() {
    if (!typed || window.confirm('Close without saving what you typed?')) onClose()
  }
  function apply(plan: Plan) {
    onClose()
    void applyInBackground(qc, plan.id, `Filling in ${name.toLowerCase()}`)
  }
  const heading = (
    <>
      <div>
        <DialogTitle>Fix by Hand: {name}</DialogTitle>
        <DialogDescription>
          {finding.summary}. The changes are written to the files; you can undo them.
        </DialogDescription>
      </div>
      <Segmented
        label="How to fix them"
        value={way}
        onChange={setWay}
        options={[
          { value: 'batch', label: 'Batch edit' },
          { value: 'each', label: 'Track by track' },
        ]}
        className="self-start"
      />
    </>
  )
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[95dvh] max-w-2xl overflow-y-auto">
        {way === 'batch' ? (
          <BatchForm
            target={{ track_ids: finding.track_ids ?? [] }}
            label={finding.summary}
            ops={[{ op: 'set', field, values: [''] }]}
            heading={heading}
            onPlan={apply}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {heading}
            <EachTrack field={field} values={values} setValues={setValues} onPlan={apply} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function EachTrack({
  field,
  values,
  setValues,
  onPlan,
}: {
  field: string
  values: Record<number, string>
  setValues: (set: (v: Record<number, string>) => Record<number, string>) => void
  onPlan: (p: Plan) => void
}) {
  const query = {
    filter: { op: 'and' as const, rules: [{ field: `tag:${field}`, op: 'empty' as const }] },
    sort: ['album', 'disc_no', 'track_no'].map((f) => ({ field: f, desc: false })),
  }
  const tracks = useInfiniteQuery({
    queryKey: ['by-hand', field],
    queryFn: ({ pageParam }) => queryTracks(query, { cursor: pageParam, limit: PAGE, with_total: false }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    // A list being filled in must not change under the user's hands.
    staleTime: Infinity,
    gcTime: 0,
  })
  const filled = Object.entries(values).filter(([, v]) => v.trim())
  const [reorganise, setReorganise] = useReorganise(filled.length ? [field] : [])
  const save = useMutation({
    mutationFn: () =>
      createBatchPlan(
        { track_ids: filled.map(([id]) => Number(id)) },
        [{ op: 'each', field, values: Object.fromEntries(filled) }],
        reorganise,
      ),
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  const set = useCallback((id: number, v: string) => setValues((all) => ({ ...all, [id]: v })), [setValues])
  const { fetchNextPage } = tracks
  const more = useCallback(() => void fetchNextPage(), [fetchNextPage])
  // Enter goes on to the next track, as in a spreadsheet.
  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    if (e.key !== 'Enter' || e.defaultPrevented || !(e.target instanceof HTMLInputElement)) return
    e.preventDefault()
    const boxes = [...e.currentTarget.querySelectorAll('input')]
    boxes[boxes.indexOf(e.target) + 1]?.focus()
  }
  return (
    <>
      {tracks.isPending && <p className="text-[13px]">Loading…</p>}
      {tracks.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {tracks.error.message}
        </p>
      )}
      <ul aria-label="Tracks" className="flex flex-col" onKeyDown={onKeyDown}>
        {tracks.data?.pages
          .flatMap((p) => p.items)
          .map((t) => (
            <TrackBox key={t.id} t={t} field={field} value={values[t.id] ?? ''} onValue={set} />
          ))}
      </ul>
      {tracks.hasNextPage && <LoadMore next={more} loading={tracks.isFetchingNextPage} />}
      <ReorganiseBox checked={reorganise} onChange={setReorganise} />
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex items-center justify-between gap-3 border-t-2 border-outline bg-popover px-6 py-3">
        <span className="text-[13px] text-muted-foreground" role="status">
          {filled.length ? `${plural(filled.length, 'track')} filled in` : 'Fill in the ones you know.'}
        </span>
        <Button onClick={() => save.mutate()} disabled={!filled.length || save.isPending}>
          {save.isPending ? 'Preparing…' : 'Save'}
        </Button>
      </div>
    </>
  )
}

const TrackBox = memo(function TrackBox({
  t,
  field,
  value,
  onValue,
}: {
  t: TrackRow
  field: string
  value: string
  onValue: (id: number, v: string) => void
}) {
  const title = t.title ?? t.file_name
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-b border-outline/20 py-3 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
      <Cover kind="track" id={t.has_art ? t.id : null} size={96} className="size-12 rounded-md" />
      <div className="min-w-0">
        <p className="truncate text-[14px] font-medium">{title}</p>
        <p className="truncate text-[12px] text-muted-foreground">
          {[t.artist, t.album].filter(Boolean).join(' · ') || 'No artist or album'}
        </p>
        <p className="truncate font-mono text-[11px] text-muted-foreground" title={t.path}>
          {t.path}
        </p>
      </div>
      <div className="max-sm:col-span-2">
        <TagInput
          aria-label={`${fieldName(field)} of ${title}`}
          placeholder={fieldName(field)}
          field={field}
          value={value}
          onValue={(v) => onValue(t.id, v)}
        />
      </div>
    </li>
  )
})
