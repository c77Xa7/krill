import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { plural } from '@/features/library/format'
import { countBatchPlan, createBatchPlan, type BatchOp, type Target } from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { ReorganiseBox, useReorganise } from '@/features/plans/plan-dialogs'

// Table columns that show a tag, and that tag.
const TAG_FIELDS: Record<string, string> = {
  title: 'title',
  artist: 'artist',
  album_artist: 'albumartist',
  album: 'album',
  genre: 'genre',
  year: 'date',
  track_no: 'tracknumber',
  disc_no: 'discnumber',
}
export const tagField = (column: string): string | null => TAG_FIELDS[column] ?? null

/** The batch operation: part of a value (plain text), or a whole value (an anchored pattern).
 * The server replaces in each of a field's values on its own, so the other values of a
 * multi-value field stay, and a ";" in the new text makes several values (decision 130). */
export function replaceOp(
  field: string,
  find: string,
  replace: string,
  matchCase: boolean,
  whole: boolean,
): BatchOp {
  if (!whole) return { op: 'replace', field, find, replace, regex: false, case_sensitive: matchCase }
  const pattern = `^${find.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
  return { op: 'replace', field, find: pattern, replace: replace.replaceAll('\\', '\\\\'), regex: true, case_sensitive: matchCase } // prettier-ignore
}

/** Find and replace in one column, over every track the table shows (its filter and search, not
 * only the rows in view). Apply writes at once with the progress toast, logged and undoable. */
export function FindReplaceDialog({
  field,
  label,
  target,
  onClose,
}: {
  field: string
  label: string
  target: Target
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [find, setFind] = useState('')
  const [replace, setReplace] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [whole, setWhole] = useState(false)
  const [reorganise, setReorganise] = useReorganise(find.trim() ? [field] : [])
  const op = replaceOp(field, find, replace, matchCase, whole)
  const [asked, setAsked] = useState(op)
  useEffect(() => {
    const t = setTimeout(() => setAsked(op), 300)
    return () => clearTimeout(t)
  }, [JSON.stringify(op)]) // eslint-disable-line react-hooks/exhaustive-deps -- by value
  const count = useQuery({
    queryKey: ['batch-count', target, asked],
    queryFn: () => countBatchPlan(target, [asked]),
    enabled: 'find' in asked && asked.find.trim() !== '' && asked.find !== '^$',
    retry: false,
  })
  const apply = useMutation({
    mutationFn: () => createBatchPlan(target, [op], reorganise),
    onSuccess: (plan) => {
      onClose()
      void applyInBackground(qc, plan.id, `Replacing in ${label}`)
    },
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (find.trim()) apply.mutate()
  }
  const radio = (value: boolean, text: string) => (
    <label className="flex items-center gap-2 text-[13px]">
      <input
        type="radio"
        name="find-replace-scope"
        checked={whole === value}
        onChange={() => setWhole(value)}
        className="size-4 accent-[var(--krill-accent)]"
      />
      {text}
    </label>
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <div>
            <DialogTitle>Find and Replace in {label}</DialogTitle>
            <DialogDescription>
              Every track the table shows, with its filter and search. Apply changes the files; you can undo
              it.
            </DialogDescription>
          </div>
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            Find
            <Input value={find} onChange={(e) => setFind(e.target.value)} maxLength={200} autoFocus />
          </label>
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            Replace with
            <Input value={replace} onChange={(e) => setReplace(e.target.value)} maxLength={1000} />
            <span className="font-normal text-muted-foreground">Leave empty to remove the text.</span>
          </label>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="sr-only">Match</legend>
            {radio(false, 'Part of a value')}
            {radio(true, 'The whole value')}
          </fieldset>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(e) => setMatchCase(e.target.checked)}
              className="size-4 accent-[var(--krill-accent)]"
            />
            Match case
          </label>
          <ReorganiseBox checked={reorganise} onChange={setReorganise} />
          <p role="status" className="text-[13px] font-semibold">
            {!find.trim()
              ? ' '
              : count.isError
                ? count.error.message
                : count.data
                  ? count.data.tracks
                    ? `${plural(count.data.tracks, 'track')} will change`
                    : 'No track matches.'
                  : 'Counting…'}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!find.trim() || count.data?.tracks === 0 || apply.isPending}>
              {apply.isPending ? 'Preparing…' : 'Apply'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
