import { useQuery } from '@tanstack/react-query'
import { Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { queryTracks } from '@/features/library/api'
import { useDebounced } from '@/lib/debounced'
import { MAX_VIRTUAL, putVirtualTags, useVirtualTags, type VirtualTag } from '@/features/tracks/virtual-tags'
import { toast } from '@/lib/toast'

const EMPTY: VirtualTag = { name: '', pattern: '' }

/** Add, change and remove virtual tags. */
export function VirtualTagsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="overflow-y-auto">
        <DialogTitle>Virtual Tags</DialogTitle>
        <DialogDescription>
          Columns made from a track’s other tags. They sort and filter like any column, and nothing is written
          to your files.
        </DialogDescription>
        <Editor />
      </DialogContent>
    </Dialog>
  )
}

function Editor() {
  const tags = useVirtualTags()
  const [draft, setDraft] = useState(EMPTY)
  /** The one being changed, or null for a new one. */
  const [editing, setEditing] = useState<VirtualTag | null>(null)
  const name = draft.name.trim()
  const pattern = draft.pattern.trim()
  const asked = useDebounced(pattern)
  const preview = useQuery({
    queryKey: ['virtual-preview', asked],
    queryFn: () => queryTracks({}, { limit: 3, with_total: false }, [asked]),
    enabled: !!asked,
    retry: false,
  })
  const others = tags.filter((t) => t.pattern !== editing?.pattern)
  const taken = others.some((t) => t.pattern === pattern || t.name.toLowerCase() === name.toLowerCase())
  const full = !editing && tags.length >= MAX_VIRTUAL
  const ready = !!name && !!pattern && !taken && !full && asked === pattern && preview.isSuccess

  const save = (next: VirtualTag[]) =>
    void putVirtualTags(next).catch((e: Error) => toast.error(`Couldn’t save: ${e.message}`))
  function submit() {
    const tag = { name, pattern }
    save(editing ? tags.map((t) => (t.pattern === editing.pattern ? tag : t)) : [...tags, tag])
    setDraft(EMPTY)
    setEditing(null)
  }

  return (
    <>
      {tags.length > 0 && (
        <ul aria-label="Your virtual tags" className="flex flex-col gap-1">
          {tags.map((t) => (
            <li key={t.pattern} className="flex items-center gap-1 rounded-md px-1 hover:bg-accent">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{t.name}</span>
                <span className="block truncate font-mono text-[12px] text-muted-foreground">
                  {t.pattern}
                </span>
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Change ${t.name}`}
                onClick={() => {
                  setDraft(t)
                  setEditing(t)
                }}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${t.name}`}
                onClick={() => save(tags.filter((x) => x.pattern !== t.pattern))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) submit()
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="virtual-name">Name</Label>
          <Input
            id="virtual-name"
            value={draft.name}
            maxLength={40}
            placeholder="Genre and decade"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="virtual-pattern">Pattern</Label>
          <Input
            id="virtual-pattern"
            className="font-mono"
            value={draft.pattern}
            maxLength={250}
            placeholder="{genre} {decade}s"
            aria-describedby="virtual-help"
            onChange={(e) => setDraft({ ...draft, pattern: e.target.value })}
          />
          <div id="virtual-help" className="text-[13px] text-muted-foreground">
            <p>
              {
                '{title} {artist} {albumartist} {album} {genre} {year} {decade} {track} {disc} {format} {bitrate} {rating} {plays}'
              }
              , or any tag by name, such as {'{mood}'}.
            </p>
            <p>
              {'{a|b}'} uses the first that has a value, {'{track:02}'} adds zeros, and a part in [ ] is left
              out when its tag is empty.
            </p>
          </div>
        </div>
        <div className="min-h-12 text-sm" role="status">
          {taken ? (
            'You already have one with this name or pattern.'
          ) : full ? (
            `You can have up to ${MAX_VIRTUAL}.`
          ) : preview.isError && asked === pattern ? (
            preview.error.message
          ) : preview.data && pattern ? (
            <ul aria-label="Examples">
              {preview.data.items.map((t) => (
                <li key={t.id} className="truncate">
                  <span className="font-medium">{t.virtual?.[0] || '(empty)'}</span>{' '}
                  <span className="text-muted-foreground">{t.title ?? t.file_name}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="button-row">
          <Button type="submit" disabled={!ready}>
            {editing ? 'Save' : 'Add'}
          </Button>
          {editing && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setDraft(EMPTY)
                setEditing(null)
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      </form>
    </>
  )
}
