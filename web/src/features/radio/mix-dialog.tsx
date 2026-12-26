import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2, Wand2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { addMix, lookupMix, updateMix, type Mix, type MixIn } from '@/features/radio/api'
import { RemoteCover } from '@/features/browse/remote-cover'
import { FormRow, GenresInput, TermInput } from '@/features/radio/fields'

type Row = { artist: string; title: string; at: string }

/** "1:02:03", "62:03" or "45" (minutes) to seconds; null when empty or unreadable. */
export function parseTime(t: string): number | null {
  const s = t.trim()
  if (!s) return null
  if (!/^\d+(:\d{1,2}){0,2}$/.test(s)) return null
  const parts = s.split(':').map(Number)
  if (parts.length === 1) return parts[0] * 60
  return parts.reduce((acc, n) => acc * 60 + n, 0)
}

export function formatTime(sec: number | null | undefined): string {
  if (sec == null) return ''
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = String(sec % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function MixDialog({
  open,
  onOpenChange,
  mix,
  shared,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  mix?: Mix
  /** The address of a new mix shared from another app: its details are fetched at once. */
  shared?: string
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <div>
          <DialogTitle>{mix ? 'Edit Mix' : 'Add a Mix'}</DialogTitle>
          <DialogDescription className="mt-1">
            A DJ mix or radio show on SoundCloud, Mixcloud, YouTube or anywhere else. It opens on its own
            site.
          </DialogDescription>
        </div>
        {open && <MixForm mix={mix} shared={shared} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function MixForm({ mix, shared, onDone }: { mix?: Mix; shared?: string; onDone: () => void }) {
  const qc = useQueryClient()
  const [m, setM] = useState<MixIn>(
    mix ? { ...mix } : { url: shared ?? '', title: '', genres: [], favourite: false },
  )
  const [rows, setRows] = useState<Row[]>(
    (mix?.tracks ?? []).map((t) => ({
      artist: t.artist ?? '',
      title: t.title ?? '',
      at: formatTime(t.at_seconds),
    })),
  )
  const set = (patch: Partial<MixIn>) => setM((cur) => ({ ...cur, ...patch }))
  const text = (k: 'artist' | 'show' | 'image_url' | 'released' | 'description') => ({
    value: m[k] ?? '',
    onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value || null }),
  })
  const lookup = useMutation({
    mutationFn: () => lookupMix(m.url),
    onSuccess: (r) => {
      if (!r.title && !r.artist && !r.image_url) {
        toast.info('No details found for that address. Fill them in yourself.')
        return
      }
      // Only fill what is empty: never overwrite what the user typed.
      setM((cur) => ({
        ...cur,
        url: r.url,
        title: cur.title || r.title || '',
        artist: cur.artist || r.artist,
        image_url: cur.image_url || r.image_url,
        description: cur.description || r.description,
      }))
    },
    onError: (e) => toast.error(e.message),
  })
  const fetchDetails = lookup.mutate
  useEffect(() => {
    if (shared) fetchDetails()
  }, [shared, fetchDetails])
  const save = useMutation({
    mutationFn: () => {
      const tracks = rows.map((r) => ({
        artist: r.artist.trim() || null,
        title: r.title.trim() || null,
        at_seconds: parseTime(r.at),
      }))
      const body = { ...m, tracks }
      return mix ? updateMix(mix.id, body) : addMix(body)
    },
    onSuccess: async (saved) => {
      toast.success(mix ? `Saved ${saved.title}` : `Added ${saved.title}`)
      await qc.invalidateQueries({ queryKey: ['mixes'] })
      await qc.invalidateQueries({ queryKey: ['vocab'] })
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <FormRow label="Address">
            <Input
              required
              type="url"
              value={m.url}
              onChange={(e) => set({ url: e.target.value })}
              placeholder="https://www.mixcloud.com/…"
            />
          </FormRow>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={!m.url || lookup.isPending}
          onClick={() => lookup.mutate()}
        >
          <Wand2 aria-hidden="true" /> {lookup.isPending ? 'Fetching…' : 'Fetch details'}
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormRow label="Title">
          <Input required value={m.title} onChange={(e) => set({ title: e.target.value })} />
        </FormRow>
        <FormRow label="DJ or artist">
          <Input {...text('artist')} />
        </FormRow>
        <FormRow label="Show or event">
          <Input {...text('show')} />
        </FormRow>
        <FormRow label="Released">
          <Input type="date" {...text('released')} />
        </FormRow>
      </div>
      <div className="flex items-end gap-3">
        {m.image_url && <RemoteCover key={m.image_url} url={m.image_url} className="size-20 shrink-0" />}
        <div className="flex-1">
          <FormRow label="Image address">
            <Input type="url" {...text('image_url')} />
          </FormRow>
        </div>
      </div>
      <GenresInput value={m.genres ?? []} onChange={(genres) => set({ genres })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TermInput kind="mood" label="Mood" value={m.mood} onChange={(mood) => set({ mood })} />
        <TermInput kind="style" label="Style" value={m.style} onChange={(style) => set({ style })} />
      </div>
      <FormRow label="Description">
        <textarea
          rows={2}
          className="rounded-md border-2 border-outline bg-surface-raised px-3 py-2 text-[14px] font-normal"
          {...text('description')}
        />
      </FormRow>
      <fieldset className="flex flex-col gap-2 rounded-lg border-2 border-outline/40 p-3">
        <legend className="px-1 text-[13px] font-semibold">Tracklist</legend>
        {rows.length > 0 && (
          <ol className="flex flex-col gap-1.5">
            {rows.map((r, i) => (
              <li key={i} className="flex items-center gap-1.5">
                <Input
                  aria-label={`Track ${i + 1} time`}
                  placeholder="0:00"
                  value={r.at}
                  onChange={(e) => setRow(i, { at: e.target.value })}
                  className="w-20 font-mono"
                />
                <Input
                  aria-label={`Track ${i + 1} artist`}
                  placeholder="Artist"
                  value={r.artist}
                  onChange={(e) => setRow(i, { artist: e.target.value })}
                  className="flex-1"
                />
                <Input
                  aria-label={`Track ${i + 1} title`}
                  placeholder="Title"
                  value={r.title}
                  onChange={(e) => setRow(i, { title: e.target.value })}
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove track ${i + 1}`}
                  onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ol>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => setRows((cur) => [...cur, { artist: '', title: '', at: '' }])}
        >
          <Plus aria-hidden="true" /> Add track
        </Button>
      </fieldset>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={m.favourite} onChange={(e) => set({ favourite: e.target.checked })} />
        Favourite
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : mix ? 'Save' : 'Add mix'}
        </Button>
      </div>
    </form>
  )
}
