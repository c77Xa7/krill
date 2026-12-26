import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { getSettings } from '@/features/library/api'
import { plural } from '@/features/library/format'
import {
  countRemoveTags,
  createRemoveTagsPlans,
  listLibraryTags,
  type LibraryTag,
} from '@/features/plans/api'
import { applyAllInBackground } from '@/features/plans/apply-toast'
import { Section } from '@/features/settings/section'
import { fieldName } from '@/features/tidy/api'
import { toast } from '@/lib/toast'

const shownName = (t: LibraryTag) => (t.name ? fieldName(t.name) : '(no name)')

/** Take whole tags out of every file that has them. */
export function RemoveTagsSection() {
  const [open, setOpen] = useState(false)
  return (
    <Section
      title="Removing Tags"
      description="Take tags you don’t want, such as the odd ones other programs leave behind, out of every file in one go."
    >
      <div>
        <Button variant="outline" onClick={() => setOpen(true)}>
          Remove tags…
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[95dvh] max-w-2xl overflow-y-auto">
          <RemoveTags onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function RemoveTags({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const tags = useQuery({ queryKey: ['library-tags'], queryFn: listLibraryTags })
  const [picked, setPicked] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const count = useQuery({
    queryKey: ['library-tags', 'count', picked],
    queryFn: () => countRemoveTags(picked),
    enabled: picked.length > 0,
  })
  const remove = useMutation({
    mutationFn: () => createRemoveTagsPlans(picked),
    onSuccess: (plans) => {
      onClose()
      void applyAllInBackground(qc, plans, `Removing ${plural(picked.length, 'tag')}`)
    },
    onError: (e) => toast.error(e.message),
  })
  const s = search.trim().toLowerCase()
  const shown = (tags.data ?? []).filter((t) => t.name.includes(s) || shownName(t).toLowerCase().includes(s))
  const others = shown.filter((t) => !t.used)
  const used = shown.filter((t) => t.used)
  const allPicked = others.every((t) => picked.includes(t.name))
  const readOnly = settings.data?.read_only ?? true
  const files = picked.length ? count.data?.tracks : 0

  const list = (label: string, items: LibraryTag[]) => (
    <ul aria-label={label} className="flex flex-col">
      {items.map((t) => (
        <li key={t.name} className="border-b border-outline/20 last:border-b-0">
          <label className="flex min-h-10 items-center gap-3 py-1.5 text-[13px]">
            <input
              type="checkbox"
              checked={picked.includes(t.name)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, t.name] : picked.filter((x) => x !== t.name))
              }
              className="size-4 shrink-0 accent-[var(--krill-accent)]"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium break-words">{shownName(t)}</span>
              <span className="block truncate text-[12px] text-muted-foreground">{t.example}</span>
            </span>
            <span className="shrink-0 text-muted-foreground">{plural(t.tracks, 'file')}</span>
          </label>
        </li>
      ))}
    </ul>
  )
  return (
    <div className="flex flex-col gap-4">
      <div>
        <DialogTitle>Remove Tags</DialogTitle>
        <DialogDescription>
          Tick the tags to take out of every file that has them. The rest of each file stays as it is, and you
          can undo it from History.
        </DialogDescription>
      </div>
      <Input
        type="search"
        aria-label="Search tags"
        placeholder="Search tags"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {tags.isPending && <p className="text-[13px]">Loading…</p>}
      {tags.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {tags.error.message}
        </p>
      )}
      {tags.data && !shown.length && <p className="text-[13px] text-muted-foreground">No tag matches.</p>}
      {others.length > 0 && (
        <section>
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-semibold">Other Tags</h3>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const names = others.map((t) => t.name)
                setPicked(
                  allPicked ? picked.filter((x) => !names.includes(x)) : [...new Set([...picked, ...names])],
                )
              }}
            >
              {allPicked ? 'Clear these' : `Select all ${others.length}`}
            </Button>
          </div>
          {list('Other tags', others)}
        </section>
      )}
      {used.length > 0 && (
        <section>
          <h3 className="font-semibold">Tags Krill and Other Players Use</h3>
          <p className="text-[13px] text-muted-foreground">
            Without these, albums can lose their names, order, artists or volume levelling.
          </p>
          {list('Tags in use', used)}
        </section>
      )}
      <div className="sticky -bottom-6 -mx-6 -mb-6 flex items-center gap-3 border-t-2 border-outline bg-popover px-6 py-3">
        <span role="status" className="min-w-0 flex-1 text-[13px] text-muted-foreground">
          {readOnly
            ? 'Turn read-only mode off to remove them.'
            : picked.length
              ? `${plural(picked.length, 'tag')} from ${files == null ? '…' : plural(files, 'file')}`
              : 'No tags ticked.'}
        </span>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          onClick={() => remove.mutate()}
          disabled={!files || readOnly || remove.isPending}
        >
          {remove.isPending ? 'Preparing…' : 'Remove'}
        </Button>
      </div>
    </div>
  )
}
