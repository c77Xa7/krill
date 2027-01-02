import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ExternalLink, ImageUp, Search, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { initials } from '@/features/browse/cover-grid'
import { waitForJob } from '@/features/library/api'
import { plural } from '@/features/library/format'
import {
  fetchPicture,
  fetchRemoteImage,
  findCovers,
  findPictures,
  googleUrl,
  searchImages,
  type ImageResult,
  type PictureKind,
} from '@/features/pictures/api'
import { jobToast } from '@/features/plans/apply-toast'
import { planDialog } from '@/features/plans/store'
import { cn } from '@/lib/utils'

/** The server's name key: trimmed, inner whitespace collapsed, case folded. */
export const pictureKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

async function refreshPictures(qc: QueryClient, kind: PictureKind) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['picture', kind] }),
    qc.invalidateQueries({ queryKey: kind === 'label' ? ['labels'] : ['artists'] }),
    kind === 'artist' && qc.invalidateQueries({ queryKey: ['artist'] }),
  ])
}

/** An artist's (round) or a label's (rounded square) picture, or initials when it has none. */
export function NamedPicture({
  kind,
  name,
  has,
  className,
  initialsClassName = 'text-3xl',
}: {
  kind: PictureKind
  name: string
  has: boolean
  className?: string
  initialsClassName?: string
}) {
  const img = useQuery({
    queryKey: ['picture', kind, pictureKey(name)],
    queryFn: ({ signal }) => fetchPicture(kind, name, signal),
    enabled: has,
    staleTime: Infinity,
    retry: false,
  })
  const url = useMemo(() => (img.data ? URL.createObjectURL(img.data) : null), [img.data])
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url])
  return (
    <div
      className={cn(
        'relative aspect-square overflow-hidden border-2 border-outline bg-surface-raised',
        kind === 'artist' ? 'rounded-full' : 'rounded-2xl',
        className,
      )}
    >
      {url && has ? (
        <img src={url} alt="" className="size-full object-cover" loading="lazy" decoding="async" />
      ) : (
        <span
          className={cn(
            'absolute inset-0 flex items-center justify-center font-bold text-muted-foreground',
            initialsClassName,
          )}
          aria-hidden="true"
        >
          {initials(name)}
        </span>
      )}
    </div>
  )
}

/** Look for pictures as a job (for these names, or for every one without a picture), then say how
 * many were found. */
export function useFindPictures(kind: PictureKind) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (names: string[] | null) => {
      const job = await waitForJob((await findPictures(kind, names)).id, 600)
      return job.result as { total?: number; found?: number; note?: string | null } | null
    },
    onSuccess: async (r) => {
      await refreshPictures(qc, kind)
      const found = r?.found ?? 0
      if (r?.note) toast.message(r.note)
      if (!r?.total) toast.message(`Every ${kind} already has a picture.`)
      else toast.success(found ? `Found ${found} of ${r.total} pictures.` : 'No pictures found.')
    },
    onError: (e) => toast.error(e.message),
  })
}

/** Settings, Library: looks for a picture of every artist or label without one. */
export function FindPicturesButton({ kind }: { kind: 'artist' | 'label' }) {
  const find = useFindPictures(kind)
  return (
    <Button variant="outline" onClick={() => find.mutate(null)} disabled={find.isPending}>
      <Sparkles aria-hidden="true" /> {find.isPending ? 'Finding…' : `Find ${kind} pictures`}
    </Button>
  )
}

/** Settings, Library: looks for a cover for every album without one. What it finds waits as a plan. */
export function FindArtworkButton() {
  const qc = useQueryClient()
  const find = useMutation({
    mutationFn: () =>
      jobToast(qc, 'Finding album artwork', findCovers, (job) => {
        const r = job.result as {
          plan_id: number | null
          total: number
          found: number
          stopped: boolean
          note: string | null
        }
        const planId = r.plan_id
        if (!r.total) return { message: 'Every album already has a cover.' }
        return {
          message: r.found
            ? `Found artwork for ${r.found.toLocaleString()} of ${plural(r.total, 'album')}`
            : `No artwork found for ${plural(r.total, 'album')}`,
          warning: r.note ?? (r.stopped ? 'Stopped. What it found so far is kept.' : undefined),
          review: planId ? () => planDialog.open({ kind: 'review', planId }) : undefined,
        }
      }),
  })
  return (
    <Button variant="outline" onClick={() => find.mutate()} disabled={find.isPending}>
      <Sparkles aria-hidden="true" /> {find.isPending ? 'Finding…' : 'Find album artwork'}
    </Button>
  )
}

/** Image search: results from the server's image sources for an album, artist or label. The user
 * picks one (or pastes, drops or chooses their own image) and `onPick` uses it. */
export function ImageSearchDialog({
  kind,
  initialQuery,
  googleText,
  what,
  onOpenChange,
  onPick,
  onPickUrl,
}: {
  kind: 'album' | 'station' | PictureKind
  initialQuery: string
  /** What to ask Google Images for; defaults to the query. */
  googleText?: string
  what: ReactNode
  onOpenChange: (open: boolean) => void
  onPick: (image: Blob) => Promise<void>
  /** Takes a result's address instead of the image itself (stations, whose logos may be anywhere). */
  onPickUrl?: (url: string) => Promise<void>
}) {
  const [text, setText] = useState(initialQuery)
  const [query, setQuery] = useState(initialQuery)
  const [chosen, setChosen] = useState<ImageResult | null>(null)
  const [own, setOwn] = useState<Blob | null>(null)
  const ownUrl = useMemo(() => (own ? URL.createObjectURL(own) : null), [own])
  useEffect(() => () => void (ownUrl && URL.revokeObjectURL(ownUrl)), [ownUrl])
  const file = useRef<HTMLInputElement>(null)
  // Logos on other sites come and go: a result that does not load is left out.
  const [broken, setBroken] = useState<string[]>([])
  const results = useQuery({
    queryKey: ['image-search', kind, query],
    queryFn: () => searchImages(kind, query),
    enabled: query.trim() !== '',
    staleTime: 5 * 60_000,
    retry: false,
  })
  const found = results.data?.filter((r) => !broken.includes(r.url))
  const use = useMutation({
    mutationFn: async () => {
      if (!own && chosen && onPickUrl) return onPickUrl(chosen.url)
      const image = own ?? (chosen ? await fetchRemoteImage(chosen.url) : null)
      if (!image) throw new Error('Choose an image first.')
      await onPick(image)
    },
    onSuccess: () => onOpenChange(false),
    onError: (e) => toast.error(e.message),
  })
  function takeOwn(files: FileList | null | undefined) {
    const f = Array.from(files ?? []).find((x) => x.type === 'image/jpeg' || x.type === 'image/png')
    if (!f) return false
    setOwn(f)
    setChosen(null)
    return true
  }
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    setQuery(text.trim())
    setChosen(null)
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] max-w-3xl overflow-y-auto"
        onPaste={(e) => {
          if (takeOwn(e.clipboardData.files)) e.preventDefault()
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          if (!takeOwn(e.dataTransfer.files)) toast.error('Drop a JPEG or PNG image.')
        }}
      >
        <div>
          <DialogTitle>Image Search</DialogTitle>
          <DialogDescription>
            Pictures for {what}. Pick one, or paste, drop or choose an image of your own.
          </DialogDescription>
        </div>
        <form onSubmit={onSubmit} className="flex gap-2">
          <label className="relative flex flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3 size-4 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="sr-only">Search for</span>
            <Input value={text} onChange={(e) => setText(e.target.value)} className="pl-9" />
          </label>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {ownUrl ? (
          <div className="flex items-center gap-4">
            <img
              src={ownUrl}
              alt="Your image"
              className="size-32 rounded-sm border-2 border-outline object-cover"
            />
            <Button variant="ghost" size="sm" onClick={() => setOwn(null)}>
              Back to the results
            </Button>
          </div>
        ) : results.isFetching ? (
          <p className="text-muted-foreground">Searching…</p>
        ) : results.isError ? (
          <p className="text-destructive">{results.error.message}</p>
        ) : !found?.length ? (
          <p className="text-muted-foreground">No images found. Try other words, or Google Images.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3" aria-label="Results">
            {found.map((r) => (
              <li key={r.url}>
                <button
                  type="button"
                  aria-pressed={chosen?.url === r.url}
                  onClick={() => setChosen(r)}
                  onDoubleClick={() => {
                    setChosen(r)
                    if (!use.isPending) use.mutate()
                  }}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-sm p-1 text-left',
                    chosen?.url === r.url && 'bg-accent ring-2 ring-[var(--krill-accent)]',
                  )}
                >
                  <img
                    src={r.thumb}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => {
                      setBroken((all) => [...all, r.url])
                      if (chosen?.url === r.url) setChosen(null)
                    }}
                    className="aspect-square w-full rounded-sm border-2 border-outline bg-surface-raised object-cover"
                    loading="lazy"
                  />
                  <span className="line-clamp-2 text-[12px]">{r.title}</span>
                  {/* Muted text is too faint on the chosen result's accent background. */}
                  <span
                    className={cn(
                      'text-[11px]',
                      chosen?.url === r.url ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {r.source}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            takeOwn(e.target.files)
            e.target.value = ''
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" asChild>
            <a href={googleUrl(googleText ?? query, true)} target="_blank" rel="noreferrer noopener">
              <ExternalLink aria-hidden="true" /> Open in Google Images
            </a>
          </Button>
          <Button variant="ghost" size="sm" onClick={() => file.current?.click()}>
            <ImageUp aria-hidden="true" /> Choose a file…
          </Button>
          <span className="flex-1" />
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => use.mutate()} disabled={(!chosen && !own) || use.isPending}>
            {use.isPending ? 'Saving…' : 'Use this image'}
          </Button>
        </div>
        <p className="text-[12px] text-muted-foreground">
          Found an image on Google? Copy it there, then paste it here with Ctrl+V.
        </p>
      </DialogContent>
    </Dialog>
  )
}
