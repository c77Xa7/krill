import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Select } from '@/components/ui/select'
import { plural } from '@/features/library/format'
import { createConvertLibraryPlans, listConvertFormats, rejectPlan, type Plan } from '@/features/plans/api'
import { applyAllInBackground } from '@/features/plans/apply-toast'
import { qualityLabel } from '@/features/plans/plan-dialogs'

const converts = (p: Plan) => (p.counts.by_kind as Record<string, number> | undefined)?.convert ?? 0

/** Convert every file in the library to one format. Counting builds the plans as drafts, so the
 * numbers are exact; Convert approves them (the dialog is where the user decides, as for
 * auto-convert), and closing without converting discards them. */
export function ConvertLibraryButton() {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const formats = useQuery({
    queryKey: ['convert-formats'],
    queryFn: listConvertFormats,
    staleTime: Infinity,
  })
  const [format, setFormat] = useState('mp3')
  const [quality, setQuality] = useState<string | null>(null)
  const [neverUp, setNeverUp] = useState(true)
  const [deleteOriginals, setDeleteOriginals] = useState(false)
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const spec = formats.data?.find((f) => f.format === format)
  const q = quality && spec?.qualities.includes(quality) ? quality : (spec?.qualities[0] ?? null)

  // Raised by every change of the options and by closing: a count begun before then is thrown away.
  const round = useRef(0)
  const reject = (all: Plan[]) => all.forEach((p) => void rejectPlan(p.id).catch(() => undefined))
  function discard() {
    round.current++
    if (plans) reject(plans)
    setPlans(null)
  }
  // Any change to the options makes the counted plans stale.
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      discard()
      set(v)
    }
  const count = useMutation({
    mutationFn: async () => {
      const started = round.current
      const counted = await createConvertLibraryPlans({
        format,
        quality: q,
        never_up: neverUp,
        delete_originals: deleteOriginals,
      })
      if (round.current === started) setPlans(counted)
      else reject(counted)
    },
    onError: (e) => toast.error(e.message),
  })
  function start() {
    if (!plans) return
    setPlans(null)
    setOpen(false)
    void applyAllInBackground(qc, plans, 'Converting the library')
  }
  const total = plans?.reduce((n, p) => n + converts(p), 0) ?? 0
  const leftOut = Number(plans?.[0]?.options.left_out ?? 0)

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          Convert library…
        </Button>
        <span className="text-[13px] text-muted-foreground">
          Convert every file in the library to one format and quality.
        </span>
      </div>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (!o) discard()
          setOpen(o)
        }}
      >
        <DialogContent className="max-w-xl">
          <div>
            <DialogTitle>Convert Library</DialogTitle>
            <DialogDescription>
              Each file is converted next to its original, with its tags and cover. Every change is logged and
              can be undone from Changes.
            </DialogDescription>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Format
              <Select value={format} onChange={(e) => change(setFormat)(e.target.value)}>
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
                onChange={(e) => change(setQuality)(e.target.value)}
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
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={neverUp}
              onChange={(e) => change(setNeverUp)(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--krill-accent)]"
            />
            <span>
              Never convert up in bitrate
              <span className="block text-muted-foreground">
                A file below this bitrate keeps its own (a 160 kbps AAC file becomes a 160 kbps MP3), and a
                file that could only go up, such as an MP3 into FLAC, is left as it is.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={deleteOriginals}
              onChange={(e) => change(setDeleteOriginals)(e.target.checked)}
              className="mt-0.5 size-4 accent-[var(--krill-accent)]"
            />
            <span>
              Delete the originals once they are converted
              <span className="block text-muted-foreground">
                Each original moves to Krill’s trash folder only after its new file is written and checked.
                Undo puts it back.
              </span>
            </span>
          </label>
          {plans && (
            <p role="status" className="text-[13px]">
              <span className="font-medium">{plural(total, 'file')} will be converted</span>
              {leftOut > 0 && `, ${plural(leftOut, 'file')} left out`}.{' '}
              <span className="text-muted-foreground">
                {plans[0]?.title.match(/\(left out: (.*)\)$/)?.[1]}
              </span>
            </p>
          )}
          <div className="flex justify-end gap-2">
            {plans ? (
              <Button type="button" variant="destructive" onClick={start}>
                Convert {plural(total, 'file')}
              </Button>
            ) : (
              <Button type="button" onClick={() => count.mutate()} disabled={!q || count.isPending}>
                {count.isPending ? 'Counting files…' : 'Count files'}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
