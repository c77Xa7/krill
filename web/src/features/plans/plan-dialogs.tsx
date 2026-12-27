import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { mayDelete } from '@/lib/profile'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { getAlbum, getAlbumTags, getSettings, listRoots } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { plural } from '@/features/library/format'
import {
  createArtPlan,
  createBatchPlan,
  createConvertPlan,
  createDeletePlan,
  createOrganisePlan,
  listConvertFormats,
  fileToBase64,
  previewOrganise,
  rejectPlan,
  type ArtSource,
  type BatchOp,
  type Plan,
  type Target,
} from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { PlanReviewDialog } from '@/features/plans/plan-review-dialog'
import { planDialog } from '@/features/plans/store'
import { TagInput } from '@/features/tags/tag-input'
import { split } from '@/features/tags/track-page'
import { fieldName, listTidyFields } from '@/features/tidy/api'
import { useSettled } from '@/lib/settled'
import { cn } from '@/lib/utils'

import { compareAlbums, compilationOf, sharedValue, type Difference } from './merge'

const FIELDS = ['title', 'artist', 'album', 'albumartist', 'compilation', 'genre', 'label', 'date', 'composer', 'comment', 'tracknumber', 'tracktotal', 'discnumber', 'disctotal'] // prettier-ignore
const OPS: { id: BatchOp['op']; label: string }[] = [
  { id: 'set', label: 'Set' },
  { id: 'clear', label: 'Clear' },
  { id: 'replace', label: 'Find and replace' },
  { id: 'case', label: 'Change case' },
  { id: 'copy', label: 'Copy to another field' },
  { id: 'renumber', label: 'Renumber tracks' },
  { id: 'strip_number', label: 'Remove track number from start' },
  { id: 'text', label: 'Text before or after (TEXTBEFORE, TEXTAFTER)' },
  { id: 'split', label: 'Split the artist from the title' },
]

const albumTagsQuery = (id: number) => ({ queryKey: ['album-tags', id], queryFn: () => getAlbumTags(id) })
const albumQuery = (id: number) => ({ queryKey: ['album', id], queryFn: () => getAlbum(id) })

/** Every plan dialog, mounted once in the app shell; any page opens one through `planDialog`. */
export function PlanDialogs() {
  const d = planDialog.use()
  const qc = useQueryClient()
  const albumIds = d?.kind === 'album' ? d.albumIds : []
  const albumTags = useQueries({ queries: albumIds.map(albumTagsQuery) })
  const albums = useQueries({ queries: albumIds.length > 1 ? albumIds.map(albumQuery) : [] })
  const ready = useSettled(
    d && d.kind !== 'review' ? d.kind : null,
    [...albumTags, ...albums].some((q) => q.isPending),
  )
  function review(plan: Plan) {
    void qc.invalidateQueries({ queryKey: ['plans'] })
    planDialog.open({ kind: 'review', planId: plan.id })
  }
  // Tag and cover edits and deletes apply straight away: the dialog is where the user decides
  // (decisions 129 and 139).
  function apply(plan: Plan) {
    planDialog.close()
    const verb = d?.kind === 'delete' ? 'Deleting' : 'Editing'
    void applyInBackground(qc, plan.id, d && 'label' in d ? `${verb} ${d.label}` : 'Editing tags')
  }
  return (
    <>
      <Dialog open={ready} onOpenChange={(open) => !open && planDialog.close()}>
        <DialogContent className="max-h-[95dvh] max-w-2xl overflow-y-auto">
          {d?.kind === 'batch' && (
            <BatchForm key={JSON.stringify(d)} target={d.target} label={d.label} ops={d.ops} onPlan={apply} />
          )}
          {d?.kind === 'organise' && <OrganiseForm target={d.target} label={d.label} onPlan={review} />}
          {d?.kind === 'art' && <ArtForm target={d.target} label={d.label} onPlan={apply} />}
          {d?.kind === 'convert' && <ConvertForm target={d.target} label={d.label} onPlan={review} />}
          {d?.kind === 'delete' && <DeleteForm target={d.target} label={d.label} onPlan={apply} />}
          {d?.kind === 'renumber' && (
            <RenumberForm key={d.albumId} albumId={d.albumId} label={d.label} onPlan={apply} />
          )}
          {d?.kind === 'album' && (
            <AlbumForm key={d.albumIds.join()} albumIds={d.albumIds} label={d.label} onPlan={apply} />
          )}
        </DialogContent>
      </Dialog>
      <PlanReviewDialog planId={d?.kind === 'review' ? d.planId : null} onClose={planDialog.close} />
    </>
  )
}

// --- batch tag editing ---------------------------------------------------------------------

export function emptyOp(op: BatchOp['op'] = 'set', field = 'genre'): BatchOp {
  switch (op) {
    case 'set':
      return { op, field, values: [''] }
    case 'clear':
      return { op, field }
    case 'replace':
      return { op, field, find: '', replace: '', regex: false, case_sensitive: false }
    case 'case':
      return { op, field, mode: 'title' }
    case 'copy':
      return { op, field, to: 'albumartist' }
    case 'renumber':
      return { op, start: 1, per_album: true, set_total: false }
    case 'map':
      return { op, field, mapping: {} }
    case 'each':
      return { op, field, values: {} }
    case 'strip_number':
      return { op, field: 'title', hash: false }
    case 'text':
      return { op, field: 'title', mode: 'after', delimiter: ' - ', instance: 1, case_sensitive: true }
    case 'split':
      return { op, field: 'title', to: 'artist', delimiter: ' - ', first: 'to' }
  }
}

export function BatchForm({
  target,
  label,
  ops: initial,
  heading,
  onPlan,
}: {
  target: Target
  label: string
  ops?: BatchOp[]
  /** Instead of its own title, where it is part of another dialog. */
  heading?: ReactNode
  onPlan: (p: Plan) => void
}) {
  const [ops, setOps] = useState<BatchOp[]>(initial?.length ? initial : [emptyOp()])
  const [reorganise, setReorganise] = useReorganise(ops.flatMap(changedFields))
  const create = useMutation({
    mutationFn: () => createBatchPlan(target, ops.map(cleanOp), reorganise),
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  const set = (i: number, op: BatchOp) => setOps(ops.map((o, j) => (j === i ? op : o)))
  const unfinished = ops.some((op) => !changedFields(op).length)
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {heading ?? (
        <div>
          <DialogTitle>Batch Edit</DialogTitle>
          <DialogDescription>
            {label}. Apply writes the changes to the files; you can undo them.
          </DialogDescription>
        </div>
      )}
      <ol className="flex flex-col gap-3">
        {ops.map((op, i) => (
          <li key={i} className="flex flex-col gap-2 rounded-lg border-2 border-outline p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={`Operation ${i + 1}`}
                value={op.op}
                onChange={(e) =>
                  set(i, emptyOp(e.target.value as BatchOp['op'], 'field' in op ? op.field : 'genre'))
                }
              >
                {OPS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </Select>
              {'field' in op && (
                <FieldSelect
                  label={`Field for operation ${i + 1}`}
                  value={op.field}
                  onChange={(field) => set(i, { ...op, field })}
                />
              )}
              {ops.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={`Remove operation ${i + 1}`}
                  onClick={() => setOps(ops.filter((_, j) => j !== i))}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              )}
            </div>
            <OpFields op={op} index={i} onChange={(next) => set(i, next)} />
          </li>
        ))}
      </ol>
      <ReorganiseBox checked={reorganise} onChange={setReorganise} />
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setOps([...ops, emptyOp()])}
          disabled={ops.length >= 20}
        >
          <Plus aria-hidden="true" /> Add operation
        </Button>
        <Button type="submit" disabled={create.isPending || unfinished}>
          {create.isPending ? 'Preparing…' : 'Apply'}
        </Button>
      </div>
      {unfinished && (
        <p className="text-[12px] text-muted-foreground">
          Fill in every operation to apply. To empty a field, choose Clear.
        </p>
      )}
    </form>
  )
}

/** Every field batch edit can change: the usual ones and every field the library's tracks have. */
function FieldSelect({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (f: string) => void
}) {
  const fields = useQuery({ queryKey: ['tidy-fields'], queryFn: listTidyFields, staleTime: 60_000 })
  const names = [...new Set([...FIELDS, ...(fields.data ?? []).map((f) => f.name), value])]
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-44">
      {names.map((f) => (
        <option key={f} value={f}>
          {fieldName(f)}
        </option>
      ))}
    </Select>
  )
}

// Tag -> the organiser tokens it fills (server/app/library/organise.py, values_for).
const TOKENS: Record<string, string[]> = {
  tracknumber: ['track', 'tracktotal'],
  discnumber: ['disc', 'disctotal'],
  date: ['date', 'year'],
}

/** Whether the organiser pattern puts any of these tags in a file's path. */
export function affectsPath(pattern: string, fields: string[]): boolean {
  const used = new Set([...pattern.matchAll(/\{([^}]*)\}/g)].flatMap((m) => m[1].split(':')[0].split('|')))
  return fields.some((f) => (TOKENS[f] ?? [f]).some((t) => used.has(t)))
}

/** The fields an operation changes; none while it is not filled in. */
export function changedFields(op: BatchOp): string[] {
  switch (op.op) {
    case 'set':
      return op.values.some((v) => v.trim()) ? [op.field] : []
    case 'replace':
      return op.find ? [op.field] : []
    case 'copy':
      return [op.to]
    case 'split':
      return [op.field ?? 'title', op.to ?? 'artist']
    case 'renumber':
      return ['tracknumber', ...(op.set_total ? ['tracktotal'] : [])]
    default:
      return [op.field ?? 'title']
  }
}

/** Off, until the edit changes a field the organiser pattern in Settings uses; once the user
 * ticks or unticks the box, their choice stays. */
export function useReorganise(fields: string[]): [boolean, (on: boolean) => void] {
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const [own, setOwn] = useState<boolean | null>(null)
  return [own ?? affectsPath(settings.data?.organiser_pattern ?? '', fields), setOwn]
}

export function ReorganiseBox({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-[13px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-[var(--krill-accent)]"
      />
      <span>
        <span className="font-medium">Reorganise the folder path</span>
        <span className="block text-muted-foreground">
          Moves the changed files to where the organiser pattern in Settings puts them with their new tags.
          Ticked by itself when you change a tag the pattern uses.
        </span>
      </span>
    </label>
  )
}

/** Values split on ";" for set (several values per field). */
export function cleanOp(op: BatchOp): BatchOp {
  if (op.op !== 'set') return op
  const values = op.values
    .flatMap((v) => v.split(';'))
    .map((v) => v.trim())
    .filter(Boolean)
  return { ...op, values: values.length ? values : [''] }
}

function OpFields({ op, index, onChange }: { op: BatchOp; index: number; onChange: (op: BatchOp) => void }) {
  const n = index + 1
  const check = (label: string, checked: boolean, on: (v: boolean) => void) => (
    <label className="flex items-center gap-2 text-[13px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => on(e.target.checked)}
        className="size-4 accent-[var(--krill-accent)]"
      />
      {label}
    </label>
  )
  switch (op.op) {
    case 'set':
      return (
        <TagInput
          aria-label={`New value for operation ${n}`}
          placeholder={
            op.field === 'compilation' ? '1 for yes, 0 for no' : 'New value; separate several with ;'
          }
          field={op.field}
          value={op.values.join('; ')}
          onValue={(v) => onChange({ ...op, values: [v] })}
        />
      )
    case 'replace':
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label={`Find for operation ${n}`}
              placeholder="Find"
              value={op.find}
              onChange={(e) => onChange({ ...op, find: e.target.value })}
              className="flex-1"
            />
            <Input
              aria-label={`Replace with for operation ${n}`}
              placeholder="Replace with"
              value={op.replace ?? ''}
              onChange={(e) => onChange({ ...op, replace: e.target.value })}
              className="flex-1"
            />
          </div>
          <div className="flex flex-wrap gap-4">
            {check('Regular expression', !!op.regex, (regex) => onChange({ ...op, regex }))}
            {check('Match case', !!op.case_sensitive, (case_sensitive) =>
              onChange({ ...op, case_sensitive }),
            )}
          </div>
        </div>
      )
    case 'case':
      return (
        <Select
          aria-label={`Case for operation ${n}`}
          value={op.mode}
          onChange={(e) => onChange({ ...op, mode: e.target.value as typeof op.mode })}
        >
          <option value="title">Title Case</option>
          <option value="sentence">Sentence case</option>
          <option value="upper">UPPER CASE</option>
          <option value="lower">lower case</option>
        </Select>
      )
    case 'copy':
      return (
        <label className="flex items-center gap-2 text-[13px]">
          to
          <FieldSelect
            label={`Copy to field for operation ${n}`}
            value={op.to}
            onChange={(to) => onChange({ ...op, to })}
          />
          <span className="text-muted-foreground">Tracks with nothing to copy stay as they are.</span>
        </label>
      )
    case 'renumber':
      return (
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-[13px]">
            Start at
            <Input
              type="number"
              min={1}
              max={9999}
              aria-label={`Start number for operation ${n}`}
              value={op.start ?? 1}
              onChange={(e) => onChange({ ...op, start: Number(e.target.value) || 1 })}
              className="w-20"
            />
          </label>
          {check('Restart for each album and disc', op.per_album ?? true, (per_album) =>
            onChange({ ...op, per_album }),
          )}
          {check('Also set the track total', !!op.set_total, (set_total) => onChange({ ...op, set_total }))}
          <p className="w-full text-[12px] text-muted-foreground">Tracks are numbered in the order shown.</p>
        </div>
      )
    case 'strip_number':
      return (
        <div className="flex flex-col gap-2">
          <p className="text-[12px] text-muted-foreground">
            Takes each track’s own number off the start of the field: “1 The Song” or “01. The Song” on track
            1 becomes “The Song”. Other leading numbers stay (“99 Luftballons” on track 4 keeps its name).
          </p>
          {check('Also a # before the number, as in “#1 The Song”', !!op.hash, (hash) =>
            onChange({ ...op, hash }),
          )}
        </div>
      )
    case 'text':
      return <TextOpFields op={op} n={n} onChange={onChange} check={check} />
    case 'split':
      return <SplitOpFields op={op} n={n} onChange={onChange} />
    default:
      return null
  }
}

type SplitOp = Extract<BatchOp, { op: 'split' }>

/** The server's split (app/library/batch.py split_two): [stays in the field, goes to `to`]. */
export function splitTwo(value: string, op: SplitOp): [string, string] | null {
  const d = op.delimiter ?? ' - '
  const at = op.first === 'field' ? value.lastIndexOf(d) : value.indexOf(d)
  if (!d || at < 0) return null
  const a = value.slice(0, at).trim()
  const b = value.slice(at + d.length).trim()
  if (!a || !b) return null
  return op.first === 'field' ? [a, b] : [b, a]
}

/** Compilations with "Artist - Title" in the title: which separator, and which part comes first. */
function SplitOpFields({ op, n, onChange }: { op: SplitOp; n: number; onChange: (op: BatchOp) => void }) {
  const [sample, setSample] = useState('cr - stained blue')
  const out = splitTwo(sample, op)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[13px]">
          Separator
          <Input
            aria-label={`Separator for operation ${n}`}
            value={op.delimiter ?? ' - '}
            onChange={(e) => onChange({ ...op, delimiter: e.target.value })}
            className="w-24 font-mono"
          />
        </label>
        <Segmented
          size="sm"
          label={`Which comes first, operation ${n}`}
          options={[
            { value: 'to', label: 'Artist first' },
            { value: 'field', label: 'Title first' },
          ]}
          value={op.first ?? 'to'}
          onChange={(first) => onChange({ ...op, first })}
        />
      </div>
      <p className="text-[12px] text-muted-foreground">
        The artist part goes to Artist, the rest stays the title. Album artist does not change, and titles
        without the separator are left as they are.
      </p>
      <label className="flex flex-wrap items-center gap-2 text-[13px]">
        Try it
        <Input
          aria-label={`Example title for operation ${n}`}
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          className="w-56"
        />
        <span className="text-muted-foreground" role="status">
          {out ? `Artist “${out[1]}”, title “${out[0]}”` : 'Left as it is'}
        </span>
      </label>
    </div>
  )
}

type TextOp = Extract<BatchOp, { op: 'text' }>

/** The text before or after the n-th delimiter, the server's rule (app/library/batch.py text_part). */
export function textPart(value: string, op: TextOp): string {
  const n = op.instance ?? 1
  const hay = op.case_sensitive === false ? value.toLowerCase() : value
  const needle = op.case_sensitive === false ? op.delimiter.toLowerCase() : op.delimiter
  const at: number[] = []
  for (let i = hay.indexOf(needle); needle && i !== -1; i = hay.indexOf(needle, i + needle.length)) at.push(i)
  if (!n || at.length < Math.abs(n)) return value
  const pos = at[n > 0 ? n - 1 : at.length + n]
  const out = (op.mode === 'before' ? value.slice(0, pos) : value.slice(pos + op.delimiter.length)).trim()
  return out || value
}

/** Excel-style: the formula it runs, shown as a code, and a sample to try it on. */
function TextOpFields({
  op,
  n,
  onChange,
  check,
}: {
  op: TextOp
  n: number
  onChange: (op: BatchOp) => void
  check: (label: string, checked: boolean, on: (v: boolean) => void) => ReactNode
}) {
  const [sample, setSample] = useState('1 - The Song - Live')
  const fn = op.mode === 'before' ? 'TEXTBEFORE' : 'TEXTAFTER'
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={`Before or after for operation ${n}`}
          value={op.mode}
          onChange={(e) => onChange({ ...op, mode: e.target.value as TextOp['mode'] })}
        >
          <option value="after">Keep the text after</option>
          <option value="before">Keep the text before</option>
        </Select>
        <Input
          aria-label={`Delimiter for operation ${n}`}
          placeholder="Delimiter, like  - "
          value={op.delimiter}
          onChange={(e) => onChange({ ...op, delimiter: e.target.value })}
          className="w-36 font-mono"
        />
        <label className="flex items-center gap-2 text-[13px]">
          Instance
          <Input
            type="number"
            min={-50}
            max={50}
            aria-label={`Instance for operation ${n}`}
            value={op.instance ?? 1}
            onChange={(e) => onChange({ ...op, instance: Number(e.target.value) || 1 })}
            className="w-20"
          />
        </label>
        {check('Match case', op.case_sensitive !== false, (case_sensitive) =>
          onChange({ ...op, case_sensitive }),
        )}
      </div>
      <code className="w-fit rounded-md border-2 border-outline bg-surface px-2 py-1 font-mono text-[12px]">
        ={fn}({op.field}, "{op.delimiter}", {op.instance ?? 1})
      </code>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <label className="flex items-center gap-2">
          Try it
          <Input
            aria-label={`Sample value for operation ${n}`}
            value={sample}
            onChange={(e) => setSample(e.target.value)}
            className="w-56"
          />
        </label>
        <span aria-live="polite">
          → <span className="font-semibold">{op.delimiter ? textPart(sample, op) : sample}</span>
        </span>
      </div>
      <p className="text-[12px] text-muted-foreground">
        A negative instance counts from the end. Values without the delimiter stay as they are.
      </p>
    </div>
  )
}

// --- renumber an album from its file names ------------------------------------------------

type AlbumTrack = Awaited<ReturnType<typeof getAlbum>>['tracks'][number]

/** The number at the start of a file name: "3 The Song.mp3" is 3, "1-03 - The Song.flac" is 3. */
export function fileNumber(name: string): number | null {
  const m = /^\s*(\d+)(?:-(\d+)\b)?/.exec(name)
  return m ? Number(m[2] ?? m[1]) : null
}

/** Tracks by disc, then the number in their file name (none last), then file name. */
export function byFileName(tracks: AlbumTrack[]): AlbumTrack[] {
  const key = (t: AlbumTrack) => fileNumber(t.file_name) ?? Infinity
  return [...tracks].sort(
    (a, b) =>
      (a.disc_no ?? 0) - (b.disc_no ?? 0) ||
      key(a) - key(b) ||
      a.file_name.localeCompare(b.file_name, undefined, { numeric: true }),
  )
}

/** New numbers in list order, counting again for each disc, as the server's renumber does. */
export function newNumbers(tracks: AlbumTrack[]): number[] {
  const next = new Map<number, number>()
  return tracks.map((t) => {
    const n = (next.get(t.disc_no ?? 0) ?? 0) + 1
    next.set(t.disc_no ?? 0, n)
    return n
  })
}

function RenumberForm({
  albumId,
  label,
  onPlan,
}: {
  albumId: number
  label: string
  onPlan: (p: Plan) => void
}) {
  const album = useQuery({ queryKey: ['album', albumId], queryFn: () => getAlbum(albumId) })
  const [order, setOrder] = useState<AlbumTrack[] | null>(null)
  const [setTotal, setSetTotal] = useState(true)
  const [reorganise, setReorganise] = useReorganise(['tracknumber', ...(setTotal ? ['tracktotal'] : [])])
  const rows = order ?? (album.data ? byFileName(album.data.tracks) : [])
  const numbers = newNumbers(rows)
  const multiDisc = new Set(rows.map((t) => t.disc_no ?? 0)).size > 1
  const create = useMutation({
    mutationFn: () =>
      createBatchPlan(
        { track_ids: rows.map((t) => t.id) },
        [{ op: 'renumber', start: 1, per_album: true, set_total: setTotal }],
        reorganise,
      ),
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function move(i: number, by: number) {
    const j = i + by
    if (j < 0 || j >= rows.length) return
    const next = [...rows]
    ;[next[i], next[j]] = [next[j], next[i]]
    setOrder(next)
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        create.mutate()
      }}
      className="flex flex-col gap-4"
    >
      <div>
        <DialogTitle>Renumber Tracks</DialogTitle>
        <DialogDescription>
          {label}. Tracks are in the order of the number their file name starts with; move any that are out of
          place. Apply writes the new numbers to the files; you can undo them.
        </DialogDescription>
      </div>
      {album.isPending && <p className="text-muted-foreground">Loading tracks…</p>}
      {album.isError && <p className="text-destructive">{album.error.message}</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border-2 border-outline">
          <table className="w-full text-[13px]">
            <thead className="bg-surface-raised text-left text-[12px] text-muted-foreground">
              <tr>
                <th className="px-2 py-1.5 font-semibold">New</th>
                <th className="px-2 py-1.5 font-semibold">Now</th>
                {multiDisc && <th className="px-2 py-1.5 font-semibold">Disc</th>}
                <th className="px-2 py-1.5 font-semibold">File name</th>
                <th className="px-2 py-1.5 font-semibold">
                  <span className="sr-only">Move</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t, i) => {
                const changed = numbers[i] !== t.track_no
                return (
                  <tr key={t.id} className="border-t border-outline/15">
                    <td className={cn('px-2 py-1 font-mono', changed && 'font-bold text-foreground')}>
                      {numbers[i]}
                    </td>
                    <td className="px-2 py-1 font-mono text-muted-foreground">{t.track_no ?? '—'}</td>
                    {multiDisc && (
                      <td className="px-2 py-1 font-mono text-muted-foreground">{t.disc_no ?? '—'}</td>
                    )}
                    <td className="max-w-0 truncate px-2 py-1" title={t.file_name}>
                      {t.file_name}
                    </td>
                    <td className="px-1 py-0.5">
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Move ${t.file_name} up`}
                          disabled={i === 0}
                          onClick={() => move(i, -1)}
                        >
                          <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Move ${t.file_name} down`}
                          disabled={i === rows.length - 1}
                          onClick={() => move(i, 1)}
                        >
                          <ArrowDown aria-hidden="true" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={setTotal} onChange={(e) => setSetTotal(e.target.checked)} />
        Also set the track total
      </label>
      <ReorganiseBox checked={reorganise} onChange={setReorganise} />
      <div className="flex flex-wrap justify-between gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setOrder(null)} disabled={!order}>
          Reset order
        </Button>
        <Button type="submit" disabled={create.isPending || rows.length === 0}>
          {create.isPending ? 'Preparing…' : 'Apply'}
        </Button>
      </div>
    </form>
  )
}

// --- album editor --------------------------------------------------------------------------

const ALBUM_FIELDS = [
  ['title', 'Track name'],
  ['artist', 'Artist'],
  ['albumartist', 'Album artist'],
  ['album', 'Album'],
  ['label', 'Label'],
  ['genre', 'Genre'],
  ['discnumber', 'Disc number'],
  ['tracknumber', 'Track number'],
  ['date', 'Year'],
  ['comment', 'Comments'],
  ['musicbrainz_albumid', 'MusicBrainz release'],
] as const
type AlbumField = (typeof ALBUM_FIELDS)[number][0]

/** One form over a whole album: each field shows the album's shared value, or "Mixed" when the
 * tracks differ. Only fields the user changes become plan operations, applied to every track.
 * Over several albums it merges them: it shows which tags differ between the albums, and the ones
 * that keep them apart are filled in with the biggest album's value. */
function AlbumForm({
  albumIds,
  label,
  onPlan,
}: {
  albumIds: number[]
  label: string
  onPlan: (p: Plan) => void
}) {
  const merging = albumIds.length > 1
  const tags = useQueries({ queries: albumIds.map(albumTagsQuery) })
  const details = useQueries({ queries: albumIds.map(albumQuery) })
  const albums = details.flatMap((q) => q.data ?? [])
  // Merging needs the albums too: what they are shown as where a tag is missing.
  const needed = merging ? [...tags, ...details] : tags
  const pending = needed.some((q) => q.isPending)
  const error = needed.find((q) => q.isError)?.error
  const [edits, setEdits] = useState<Record<string, string>>({})
  const id = useId()
  const [file, setFile] = useState<File | null>(null)
  const rowsOf = tags.map((q) => q.data ?? [])
  const rows = rowsOf.flat()
  // Field -> the shared value ('; '-joined), or null when the tracks disagree.
  const shared = Object.fromEntries(ALBUM_FIELDS.map(([key]) => [key, sharedValue(rows, key)]))
  const isCompilation = compilationOf(rows)
  const compare = merging && !pending && !error ? compareAlbums(albums, rowsOf) : null
  const apart = compare?.apart ?? {}
  // What keeps the albums apart comes first; a release ID is only there for that.
  const fields = [
    ...ALBUM_FIELDS.filter(([key]) => key in apart),
    ...ALBUM_FIELDS.filter(([key]) => !(key in apart) && key !== 'musicbrainz_albumid'),
  ]
  const valueOf = (key: AlbumField) => edits[key] ?? apart[key] ?? shared[key] ?? ''
  /** Tags that still keep the albums apart, because nothing is filled in for them. */
  const unset = fields.filter(([key]) => key in apart && !split(valueOf(key)).length)
  const [compilation, setCompilation] = useState<boolean | null>(null)
  const ops: BatchOp[] = fields.flatMap(([key]): BatchOp[] => {
    if (!(key in edits) && !(key in apart)) return []
    // An album has one name, which may hold a ";" itself.
    const values = (v: string) => (key === 'album' ? [v.trim()].filter(Boolean) : split(v))
    const next = values(valueOf(key))
    const before = shared[key]
    if (before === null ? !next.length : next.join('\u0000') === values(before).join('\u0000')) return []
    return [next.length ? { op: 'set', field: key, values: next } : { op: 'clear', field: key }]
  })
  if (compilation !== null && compilation !== isCompilation)
    ops.push(
      compilation
        ? { op: 'set', field: 'compilation', values: ['1'] }
        : { op: 'clear', field: 'compilation' },
    )
  const [reorganise, setReorganise] = useReorganise(ops.flatMap(changedFields))
  const create = useMutation({
    mutationFn: async () => {
      const target = { track_ids: rows.map((r) => r.track_id) }
      const tagPlan = ops.length ? await createBatchPlan(target, ops, reorganise) : null
      let artPlan: Plan | null = null
      if (file) {
        const name = file.type === 'image/png' ? 'cover.png' : 'cover.jpg'
        artPlan = await createArtPlan(target, 'upload', await fileToBase64(file), name)
      }
      return { tagPlan, artPlan }
    },
    onSuccess: ({ tagPlan, artPlan }) => {
      for (const plan of [tagPlan, artPlan]) if (plan) onPlan(plan)
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (ops.length || file) create.mutate()
  }
  const a = albums[0]
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>{merging ? 'Merge Albums' : 'Edit Album'}</DialogTitle>
        <DialogDescription>
          {label}
          {rows.length ? `, ${plural(rows.length, 'track')}` : ''}.{' '}
          {merging
            ? 'They show as separate albums because the tags marked “Keeps them apart” differ. Press a value under a tag to use it for every track. You can undo the merge.'
            : 'Changes apply to every track; you can undo them.'}
        </DialogDescription>
      </div>
      {compare && (
        <ol aria-label="Albums to merge" className="flex max-h-56 flex-col gap-2 overflow-y-auto">
          {albums.map((x, i) => (
            <li key={x.id} className="flex items-center gap-3 text-[13px]">
              <span className="w-5 shrink-0 text-right font-mono font-bold">{i + 1}</span>
              <Cover kind="album" id={x.has_art ? x.id : null} size={96} className="w-10 shrink-0" />
              <span className="min-w-0">
                <span className="block truncate font-semibold">{x.title}</span>
                <span className="block truncate text-muted-foreground">
                  {[x.album_artist, x.year, plural(x.track_count, 'track')].filter(Boolean).join(' · ')}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {pending ? (
        <p className="text-muted-foreground">Loading tags…</p>
      ) : error ? (
        <p className="text-destructive">{error.message}</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map(([key, text]) => {
            const mixed = shared[key] === null
            return (
              <div key={key} className="flex min-w-0 flex-col gap-1 text-[13px] font-medium">
                <span className="flex flex-wrap items-center gap-x-2">
                  <label htmlFor={`${id}-${key}`}>{text}</label>
                  {key in apart && (
                    <span className="rounded bg-primary px-1.5 text-[11px] font-bold text-primary-foreground">
                      Keeps them apart
                    </span>
                  )}
                </span>
                <TagInput
                  id={`${id}-${key}`}
                  field={key}
                  value={valueOf(key)}
                  placeholder={mixed ? 'Mixed' : undefined}
                  onValue={(v) => setEdits({ ...edits, [key]: v })}
                  className="placeholder:text-muted-foreground placeholder:italic"
                />
                <Differences
                  field={text}
                  found={compare?.differ[key]}
                  onUse={(v) => setEdits({ ...edits, [key]: v })}
                />
              </div>
            )
          })}
          <div className="flex flex-col gap-1 text-[13px] font-medium">
            <label htmlFor={`${id}-compilation`}>Compilation</label>
            <Select
              id={`${id}-compilation`}
              value={(compilation ?? isCompilation) === null ? '' : String(compilation ?? isCompilation)}
              onChange={(e) => setCompilation(e.target.value === 'true')}
            >
              {isCompilation === null && (
                <option value="" disabled>
                  Mixed
                </option>
              )}
              <option value="false">No</option>
              <option value="true">Yes</option>
            </Select>
            <Differences
              field="Compilation"
              found={compare?.differ.compilation}
              onUse={(v) => setCompilation(v === 'Yes')}
            />
          </div>
          <div className="flex items-center gap-3 sm:col-span-2">
            {!merging && (
              <Cover kind="album" id={a?.has_art ? a.id : null} size={96} className="w-16 shrink-0" />
            )}
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Album art
              <input
                type="file"
                accept="image/jpeg,image/png"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="text-[13px] font-normal"
              />
            </label>
          </div>
        </div>
      )}
      {compare?.sameNumbers && (
        <p className="text-[13px]">
          Some of these tracks have the same disc and track number. If the albums are the discs of one set,
          give each its own disc number first, with Edit album; otherwise use Renumber tracks after merging.
        </p>
      )}
      <ReorganiseBox checked={reorganise} onChange={setReorganise} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={!rows.length || !!file}
          title={file ? 'Apply the new album art first' : undefined}
          onClick={() =>
            planDialog.open({ kind: 'batch', target: { track_ids: rows.map((r) => r.track_id) }, label, ops })
          }
        >
          More operations…
        </Button>
        <Button
          type="submit"
          disabled={(!ops.length && !file) || create.isPending || pending || unset.length > 0}
        >
          {create.isPending ? 'Preparing…' : merging ? 'Merge' : 'Apply'}
        </Button>
      </div>
      {unset.length > 0 && (
        <p className="text-[12px] text-muted-foreground">
          To merge, fill in: {unset.map(([, text]) => text).join(', ')}.
        </p>
      )}
    </form>
  )
}

/** What each album has for a tag they differ on; a value is a button that uses it for all. */
function Differences({
  field,
  found,
  onUse,
}: {
  field: string
  found?: Difference[]
  onUse: (value: string) => void
}) {
  if (!found) return null
  return (
    <ul aria-label={`${field} per album`} className="flex flex-col gap-1 font-normal">
      {found.map(({ albums, value, mixed, shownAs }) => {
        const use = value || shownAs
        const none = value === null ? `Mixed${mixed ? `: ${mixed}` : ''}` : 'Empty'
        return (
          <li key={albums[0]} className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 font-mono text-[12px] font-bold">
              <span className="sr-only">Album </span>
              {albums.join(', ')}
            </span>
            {use ? (
              <button
                type="button"
                className="min-w-0 rounded-sm text-left break-words underline decoration-dotted underline-offset-2 hover:decoration-solid"
                title={`Use “${use}” for all`}
                onClick={() => onUse(use)}
              >
                {value || `${none} (shown as ${shownAs})`}
              </button>
            ) : (
              <span className="min-w-0 break-words text-muted-foreground italic">{none}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

// --- organiser -----------------------------------------------------------------------------

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function OrganiseForm({
  target,
  label,
  onPlan,
}: {
  target: Target
  label: string
  onPlan: (p: Plan) => void
}) {
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const [pattern, setPattern] = useState<string | null>(null)
  const [cleanup, setCleanup] = useState(true)
  const current = pattern ?? settings.data?.organiser_pattern ?? ''
  const debounced = useDebounced(current, 300)
  const preview = useQuery({
    queryKey: ['organise-preview', target, debounced],
    queryFn: () => previewOrganise(target, debounced),
    enabled: !!debounced,
    retry: false,
  })
  const create = useMutation({
    mutationFn: () => createOrganisePlan(target, current, cleanup),
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Organise Files</DialogTitle>
        <DialogDescription>
          {label}. Files move inside their library folder only after you approve the plan.
        </DialogDescription>
      </div>
      <label className="flex flex-col gap-1 text-[13px] font-medium">
        Pattern
        <Input
          value={current}
          onChange={(e) => setPattern(e.target.value)}
          className="font-mono"
          spellCheck={false}
        />
        <span className="font-normal text-muted-foreground">
          Tokens: {'{albumartist} {artist} {album} {year} {disc} {track:02} {title} {genre}'}. {'{a|b}'} uses
          the first with a value; {'[ … ]'} is left out when a token inside is empty.
        </span>
      </label>
      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={cleanup}
          onChange={(e) => setCleanup(e.target.checked)}
          className="size-4 accent-[var(--krill-accent)]"
        />
        Remove folders left empty
      </label>
      <section
        aria-label="Preview"
        className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-lg border-2 border-outline p-3"
      >
        <p className="text-[12px] font-semibold text-muted-foreground">Preview (first 50 files)</p>
        {preview.isError && <p className="text-[13px] text-destructive">{preview.error.message}</p>}
        {preview.data?.map((r) => (
          <p key={r.track_id} className="truncate font-mono text-[12px]" title={`${r.old}\n→ ${r.new}`}>
            {r.old === r.new ? <span className="text-muted-foreground">{r.new} (stays)</span> : r.new}
            {r.notes.length > 0 && <span className="ml-2 text-muted-foreground">({r.notes.join('; ')})</span>}
          </p>
        ))}
      </section>
      <div className="flex justify-end">
        <Button type="submit" disabled={!current || create.isPending}>
          {create.isPending ? 'Building plan…' : 'Review moves'}
        </Button>
      </div>
    </form>
  )
}

// --- cover art -----------------------------------------------------------------------------

function ArtForm({ target, label, onPlan }: { target: Target; label: string; onPlan: (p: Plan) => void }) {
  const [source, setSource] = useState<ArtSource>('upload')
  const [file, setFile] = useState<File | null>(null)
  const [saveFolder, setSaveFolder] = useState(true)
  const create = useMutation({
    mutationFn: async () => {
      if (source !== 'upload') return createArtPlan(target, source, null, null)
      if (!file) throw new Error('Choose an image first.')
      const name = file.type === 'image/png' ? 'cover.png' : 'cover.jpg'
      return createArtPlan(target, 'upload', await fileToBase64(file), saveFolder ? name : null)
    },
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  const radio = (value: ArtSource, text: string) => (
    <label className="flex items-center gap-2 text-[13px]">
      <input
        type="radio"
        name="art-source"
        checked={source === value}
        onChange={() => setSource(value)}
        className="size-4 accent-[var(--krill-accent)]"
      />
      {text}
    </label>
  )
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Cover Art</DialogTitle>
        <DialogDescription>
          {label}. Apply changes the files; the old covers are kept so you can undo.
        </DialogDescription>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">Where the cover comes from</legend>
        {radio('upload', 'Upload an image (JPEG or PNG, up to 10 MB)')}
        {radio('folder', 'Embed the album’s folder image')}
        {radio('remove', 'Remove the embedded cover')}
      </fieldset>
      {source === 'upload' && (
        <div className="flex flex-col gap-2">
          <input
            type="file"
            accept="image/jpeg,image/png"
            aria-label="Image file"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="text-[13px]"
          />
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={saveFolder}
              onChange={(e) => setSaveFolder(e.target.checked)}
              className="size-4 accent-[var(--krill-accent)]"
            />
            Also save it as cover.jpg (or cover.png) in each folder
          </label>
        </div>
      )}
      <div className="flex justify-end">
        <Button type="submit" disabled={create.isPending || (source === 'upload' && !file)}>
          {create.isPending ? 'Preparing…' : 'Apply'}
        </Button>
      </div>
    </form>
  )
}

// --- converting and deleting files ---------------------------------------------------------

/** "320" → "320 kbps", "v0" → "VBR V0", "q6" → "Quality 6", FLAC "8" → "Level 8". */
export function qualityLabel(format: string, q: string): string {
  if (format === 'mp3' && q.startsWith('v')) return `VBR V${q.slice(1)} (variable)`
  if (format === 'vorbis') return `Quality ${q.slice(1)}`
  if (format === 'flac') return `Compression level ${q}`
  if (format === 'alac') return 'Lossless'
  return `${q} kbps`
}

function ConvertForm({
  target,
  label,
  onPlan,
}: {
  target: Target
  label: string
  onPlan: (p: Plan) => void
}) {
  const formats = useQuery({
    queryKey: ['convert-formats'],
    queryFn: listConvertFormats,
    staleTime: Infinity,
  })
  const roots = useQuery({ queryKey: ['roots'], queryFn: listRoots })
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const [format, setFormat] = useState('mp3')
  const [quality, setQuality] = useState<string | null>(null)
  const [destination, setDestination] = useState<'source' | 'folder'>('source')
  const [rootId, setRootId] = useState<number | null>(null)
  const [pattern, setPattern] = useState<string | null>(null)
  const [deleteOriginals, setDeleteOriginals] = useState(false)
  const spec = formats.data?.find((f) => f.format === format)
  const q = quality && spec?.qualities.includes(quality) ? quality : (spec?.qualities[0] ?? null)
  const root = rootId ?? roots.data?.[0]?.id ?? null
  const currentPattern = pattern ?? settings.data?.organiser_pattern ?? ''
  const create = useMutation({
    mutationFn: () =>
      createConvertPlan(target, {
        format,
        quality: q,
        destination,
        root_id: destination === 'folder' ? root : null,
        pattern: destination === 'folder' ? currentPattern : null,
        delete_originals: deleteOriginals,
      }),
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Convert Files</DialogTitle>
        <DialogDescription>
          {label}. Tags and covers are copied to the new files. Nothing is written until you approve the plan,
          and undo removes the new files again.
        </DialogDescription>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Format
          <Select value={format} onChange={(e) => setFormat(e.target.value)}>
            {(formats.data ?? []).map((f) => (
              <option key={f.format} value={f.format}>
                {f.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Quality
          <Select
            value={q ?? ''}
            onChange={(e) => setQuality(e.target.value)}
            disabled={(spec?.qualities.length ?? 0) < 2}
          >
            {(spec?.qualities ?? []).map((v) => (
              <option key={v} value={v}>
                {qualityLabel(format, v)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-medium">Save the new files</legend>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="radio"
            name="convert-destination"
            checked={destination === 'source'}
            onChange={() => setDestination('source')}
            className="size-4 accent-[var(--krill-accent)]"
          />
          Next to the originals, in the same folder
        </label>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="radio"
            name="convert-destination"
            checked={destination === 'folder'}
            onChange={() => setDestination('folder')}
            className="size-4 accent-[var(--krill-accent)]"
          />
          In another folder
        </label>
        {destination === 'folder' && (
          <div className="ml-6 flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Library folder
              <Select value={root ?? ''} onChange={(e) => setRootId(Number(e.target.value))}>
                {(roots.data ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Folders and file names inside it
              <Input
                value={currentPattern}
                onChange={(e) => setPattern(e.target.value)}
                className="font-mono"
                spellCheck={false}
              />
              <span className="font-normal text-muted-foreground">
                The organiser’s tokens, for example {'MP3/{albumartist}/{album}/{track:02} - {title}'}. Add a
                folder in Settings to keep converted files apart from your library.
              </span>
            </label>
          </div>
        )}
      </fieldset>
      {mayDelete() && (
        <label className="flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={deleteOriginals}
            onChange={(e) => setDeleteOriginals(e.target.checked)}
            className="mt-0.5 size-4 accent-[var(--krill-accent)]"
          />
          <span>
            Delete the originals once they are converted
            <span className="block text-muted-foreground">
              Each original moves to Krill’s trash folder only after its new file is written and checked. Undo
              puts it back.
            </span>
          </span>
        </label>
      )}
      <p className="text-[12px] text-muted-foreground">
        Files already in this format, or already converted, are left out.
      </p>
      <div className="flex justify-end">
        <Button type="submit" disabled={!q || create.isPending || (destination === 'folder' && !root)}>
          {create.isPending ? 'Building plan…' : 'Review conversion'}
        </Button>
      </div>
    </form>
  )
}

function DeleteForm({ target, label, onPlan }: { target: Target; label: string; onPlan: (p: Plan) => void }) {
  const [cleanup, setCleanup] = useState(true)
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const forGood = settings.data?.bypass_trash ?? false
  const create = useMutation({
    mutationFn: async () => {
      const plan = await createDeletePlan(target, cleanup)
      // Deleting must do what this dialog said: the setting may have changed since it was read.
      if (!!plan.options.permanent !== forGood) {
        void rejectPlan(plan.id).catch(() => undefined)
        void settings.refetch()
        throw new Error('The trash setting has just changed. Read what happens to the files, then try again.')
      }
      return plan
    },
    onSuccess: onPlan,
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    create.mutate()
  }
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>Delete Files</DialogTitle>
        <DialogDescription>
          {settings.isError
            ? `${label}. Krill could not check whether deleted files go to its trash (${settings.error.message}), so nothing can be deleted now.`
            : !settings.data
              ? `${label}. Checking where deleted files go…`
              : forGood
                ? `${label}. The files are deleted for good: Krill’s trash is turned off in Settings, so undo cannot bring them back.`
                : `${label}. The files move to Krill’s trash folder (in its data folder), and undo puts them back.`}
        </DialogDescription>
      </div>
      <label className="flex items-start gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={cleanup}
          onChange={(e) => setCleanup(e.target.checked)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          Remove folders left with no audio
          <span className="block text-muted-foreground">
            {forGood
              ? 'Leftover images, .cue, .log and similar files are deleted too.'
              : 'Leftover images, .cue, .log and similar files go to the trash folder too.'}
          </span>
        </span>
      </label>
      <div className="flex justify-end">
        <Button type="submit" variant="destructive" disabled={create.isPending || !settings.isSuccess}>
          {create.isPending ? 'Deleting…' : forGood ? 'Delete for Good' : 'Delete'}
        </Button>
      </div>
    </form>
  )
}
