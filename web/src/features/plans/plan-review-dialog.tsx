import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowRight, Check, Pencil, Undo2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { plural } from '@/features/library/format'
import {
  editPlanItem,
  fetchPlanImage,
  getPlan,
  listAllPlanItems,
  rejectPlan,
  setIncluded,
  undoPlan,
  type Plan,
  type PlanItem,
} from '@/features/plans/api'
import { applyInBackground, jobToast, undone } from '@/features/plans/apply-toast'
import { usePhoneLayout } from '@/lib/phone'
import { cn } from '@/lib/utils'

const ROW = 64
const KIND_LABELS: Record<string, string> = {
  tags: 'Tags',
  move: 'Move',
  art: 'Cover',
  folder_image: 'Folder image',
  personal: 'Rating or stats',
  convert: 'Convert',
  trash: 'Delete',
}
const STATUS_LABELS: Record<string, string> = {
  draft: 'Waiting for review',
  applying: 'Applying…',
  applied: 'Applied',
  partial: 'Partly applied',
  failed: 'Failed',
  rejected: 'Rejected',
}

const show = (v: string[] | null | undefined) => (v && v.length ? v.join('; ') : '(empty)')

/** One line per changed field: "title: Old → New". */
export function describeChange(
  item: PlanItem,
  permanent = false,
): { field: string; old: string; new: string }[] {
  if (item.kind === 'move') {
    const c = item.changes.path
    return [{ field: 'path', old: show(c?.old), new: show(c?.new) }]
  }
  if (item.kind === 'convert') {
    const c = item.changes.convert
    return [{ field: 'convert', old: show(c?.old), new: show(c?.new) }]
  }
  if (item.kind === 'trash') {
    return [
      {
        field: 'delete',
        old: show(item.changes.trash?.old),
        new: permanent ? 'deleted for good' : 'Krill’s trash folder',
      },
    ]
  }
  if (item.kind === 'art') {
    return [{ field: 'cover', old: item.changes.art?.old ? 'a cover' : 'no cover', new: item.changes.art?.new ? 'new cover' : 'no cover' }] // prettier-ignore
  }
  if (item.kind === 'folder_image') {
    const [name] = Object.keys(item.changes)
    return [{ field: name, old: item.changes[name]?.old ? 'an image' : 'none', new: 'new image' }]
  }
  return Object.entries(item.changes).map(([field, c]) => ({ field, old: show(c.old), new: show(c.new) }))
}

export function PlanImage({ planId, imageId }: { planId: number; imageId: number }) {
  const blob = useQuery({
    queryKey: ['plan-image', planId, imageId],
    queryFn: () => fetchPlanImage(planId, imageId),
    staleTime: Infinity,
  })
  const url = useMemo(() => (blob.data ? URL.createObjectURL(blob.data) : null), [blob.data])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return url ? (
    <img
      src={url}
      alt="New cover"
      className="size-10 shrink-0 rounded-sm border-2 border-outline object-cover"
    />
  ) : (
    <span
      className="size-10 shrink-0 rounded-sm border-2 border-outline bg-surface-raised"
      aria-hidden="true"
    />
  )
}

/** The dry-run review: every item with old and new values, include or exclude each, edit new
 * values, then Approve (the only way a plan reaches the files) or Reject. */
export function PlanReviewDialog({ planId, onClose }: { planId: number | null; onClose: () => void }) {
  return (
    <Dialog open={planId != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="h-[85dvh] max-w-5xl">
        {planId != null && <PlanReview planId={planId} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function PlanReview({ planId, onClose }: { planId: number; onClose: () => void }) {
  const qc = useQueryClient()
  const plan = useQuery({ queryKey: ['plan', planId], queryFn: () => getPlan(planId) })
  const items = useQuery({ queryKey: ['plan-items', planId], queryFn: () => listAllPlanItems(planId) })
  const [editing, setEditing] = useState<PlanItem | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const rows = items.data ?? []
  // Phones wrap each change so the whole path can be read before approving: rows are measured.
  const phone = usePhoneLayout()
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual is not compiler-safe; this component opts out.
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 12,
  })

  const p = plan.data
  const draft = p?.status === 'draft'
  const included = rows.filter((i) => i.include).length
  const permanent = !!p?.options.permanent

  function patchItems(update: (items: PlanItem[]) => PlanItem[]) {
    qc.setQueryData<PlanItem[]>(['plan-items', planId], (old) => (old ? update(old) : old))
  }
  function refresh(next?: Plan) {
    if (next) qc.setQueryData(['plan', planId], next)
    void qc.invalidateQueries({ queryKey: ['plans'] })
  }

  const toggle = useMutation({
    mutationFn: (item: PlanItem) => editPlanItem(planId, item.id, { include: !item.include }),
    onMutate: (item) => patchItems((all) => all.map((i) => (i.id === item.id ? { ...i, include: !i.include } : i))), // prettier-ignore
    onSuccess: (item) => patchItems((all) => all.map((i) => (i.id === item.id ? item : i))),
    onError: (e, item) => {
      patchItems((all) => all.map((i) => (i.id === item.id ? item : i)))
      toast.error(e.message)
    },
  })
  const includeAll = useMutation({
    mutationFn: (include: boolean) => setIncluded(planId, include, null),
    onSuccess: (next, include) => {
      patchItems((all) => all.map((i) => ({ ...i, include })))
      refresh(next)
    },
    onError: (e) => toast.error(e.message),
  })
  // Approve applies in the background with the toast, like every change to files.
  function approve(title: string) {
    onClose()
    void applyInBackground(qc, planId, title)
  }
  const reject = useMutation({
    mutationFn: () => rejectPlan(planId),
    onSuccess: (next) => {
      refresh(next)
      toast.success('Plan rejected. Nothing was changed.')
      onClose()
    },
    onError: (e) => toast.error(e.message),
  })
  function undo(title: string) {
    onClose()
    void jobToast(qc, `Undoing: ${title}`, () => undoPlan(planId), undone).then(() =>
      qc.invalidateQueries({ queryKey: ['plan', planId] }),
    )
  }

  if (!p) {
    return (
      <>
        <DialogTitle>Review Changes</DialogTitle>
        <DialogDescription>{plan.isError ? plan.error.message : 'Loading…'}</DialogDescription>
      </>
    )
  }
  const result = p.result as Record<string, number>
  const byKind = Object.entries(p.counts.by_kind as Record<string, number>)

  return (
    <>
      <div className="flex flex-col gap-1">
        <DialogTitle className="truncate max-md:whitespace-normal">{p.title}</DialogTitle>
        <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge variant="outline">{STATUS_LABELS[p.status] ?? p.status}</Badge>
          <span>
            {plural(p.counts.tracks as number, 'track')} ·{' '}
            {byKind.map(([k, n]) => `${n.toLocaleString()} ${KIND_LABELS[k] ?? k}`).join(' · ')}
          </span>
          {!draft && p.status !== 'rejected' && result.applied != null && (
            <span>
              {result.applied.toLocaleString()} applied
              {result.stale ? ` · ${result.stale.toLocaleString()} changed since (left alone)` : ''}
              {result.failed ? ` · ${result.failed.toLocaleString()} failed` : ''}
              {result.skipped ? ` · ${result.skipped.toLocaleString()} skipped` : ''}
              {result.folders_removed ? ` · ${plural(result.folders_removed, 'empty folder')} removed` : ''}
            </span>
          )}
        </DialogDescription>
      </div>

      {draft && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => includeAll.mutate(true)}
            disabled={includeAll.isPending}
          >
            Include all
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => includeAll.mutate(false)}
            disabled={includeAll.isPending}
          >
            Exclude all
          </Button>
          <span className="ml-auto text-[13px] font-semibold" role="status">
            {included.toLocaleString()} of {plural(rows.length, 'item')} included
          </span>
        </div>
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto rounded-lg border-2 border-outline"
        role="list"
        aria-label="Changes"
        aria-busy={items.isPending}
      >
        {items.isPending && <p className="p-4 text-muted-foreground">Loading changes…</p>}
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((v) => {
            const item = rows[v.index]
            const lines = describeChange(item, permanent)
            return (
              <div
                key={item.id}
                role="listitem"
                data-index={v.index}
                ref={phone ? virtual.measureElement : undefined}
                className={cn(
                  'absolute flex w-full items-center gap-3 border-b border-outline/15 px-3',
                  phone && 'min-h-16 py-2',
                  !item.include && 'opacity-55',
                )}
                style={{ height: phone ? undefined : ROW, transform: `translateY(${v.start}px)` }}
              >
                <input
                  type="checkbox"
                  checked={item.include}
                  disabled={!draft || toggle.isPending}
                  onChange={() => toggle.mutate(item)}
                  aria-label={`Include ${item.title ?? item.path}`}
                  className="size-4 shrink-0 accent-[var(--krill-accent)]"
                />
                {item.image_id != null && <PlanImage planId={planId} imageId={item.image_id} />}
                <div className="min-w-0 flex-1">
                  <p className={cn('truncate text-[13px] font-semibold', phone && 'whitespace-normal')}>
                    {item.title ?? item.path.split('/').pop()}
                    <span className="ml-2 font-normal text-muted-foreground">{item.artist}</span>
                  </p>
                  <p
                    className={cn(
                      'truncate font-mono text-[12px] text-muted-foreground',
                      phone && 'whitespace-normal break-all',
                    )}
                    title={lines.map((l) => `${l.field}: ${l.old} → ${l.new}`).join('\n')}
                  >
                    {lines.map((l, i) => (
                      <span key={l.field} className={cn(i > 0 && 'ml-3', phone && 'block ml-0')}>
                        <span className="text-foreground">{l.field}</span> {l.old}{' '}
                        <ArrowRight className="inline size-3" aria-label="to" />{' '}
                        <span className="text-foreground">{l.new}</span>
                      </span>
                    ))}
                  </p>
                  {(item.note || item.error) && (
                    <p className="truncate text-[12px] text-muted-foreground">{item.error ?? item.note}</p>
                  )}
                </div>
                {item.status !== 'pending' && (
                  <Badge variant="outline" className="shrink-0">
                    {item.status}
                  </Badge>
                )}
                {draft && ['tags', 'move', 'personal'].includes(item.kind) && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setEditing(item)}
                    aria-label={`Edit new values for ${item.title ?? item.path}`}
                    title="Edit new values"
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {editing && (
        <ItemEditor
          key={editing.id}
          planId={planId}
          item={editing}
          onDone={(next) => {
            if (next) patchItems((all) => all.map((i) => (i.id === next.id ? next : i)))
            setEditing(null)
          }}
        />
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {draft ? (
          <>
            <Button variant="outline" onClick={() => reject.mutate()} disabled={reject.isPending}>
              <X aria-hidden="true" /> Reject
            </Button>
            <Button
              onClick={() => approve(p.title)}
              // What is approved is what the server has: an open edit or a tick on its way is not yet.
              disabled={!included || !!editing || toggle.isPending || includeAll.isPending}
              title={editing ? 'Save or cancel your edit first' : undefined}
            >
              <Check aria-hidden="true" />
              Approve {plural(included, 'change')}
            </Button>
          </>
        ) : (
          <>
            {['applied', 'partial'].includes(p.status) && !permanent && (
              <Button variant="outline" onClick={() => undo(p.title)}>
                <Undo2 aria-hidden="true" /> Undo this plan
              </Button>
            )}
            <Button onClick={onClose}>Done</Button>
          </>
        )}
      </div>
    </>
  )
}

function ItemEditor({
  planId,
  item,
  onDone,
}: {
  planId: number
  item: PlanItem
  onDone: (next: PlanItem | null) => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(item.changes).map(([f, c]) => [f, (c.new ?? []).join('; ')])),
  )
  const save = useMutation({
    mutationFn: () =>
      editPlanItem(planId, item.id, {
        new: Object.fromEntries(
          Object.entries(values).map(([f, v]) => {
            const parts = f === 'path' ? [v.trim()] : v.split(';').map((s) => s.trim())
            const clean = parts.filter(Boolean)
            return [f, clean.length ? clean : null]
          }),
        ),
      }),
    onSuccess: (next) => onDone(next),
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    save.mutate()
  }
  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-2 rounded-lg border-2 border-outline p-3"
      aria-label="Edit new values"
    >
      <p className="text-[13px] font-semibold">
        New values for {item.title ?? item.path}
        <span className="ml-2 font-normal text-muted-foreground">Separate several values with “;”.</span>
      </p>
      {Object.keys(values).map((f) => (
        <label key={f} className="flex items-center gap-3 text-[13px]">
          <span className="w-36 shrink-0 font-mono">{f}</span>
          <Input
            size="sm"
            value={values[f]}
            onChange={(e) => setValues({ ...values, [f]: e.target.value })}
          />
        </label>
      ))}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  )
}
