import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { waitForJob } from '@/features/library/api'
import {
  lookupBandcamp,
  lookupMusicBrainz,
  rejectPlan,
  searchTags,
  type TagCandidate,
  type TagSearchResult,
} from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { cn } from '@/lib/utils'

const SOURCE = { musicbrainz: 'MusicBrainz', bandcamp: 'Bandcamp' } as const
const ALBUM_LINK = /^https:\/\/[a-z0-9-]+\.bandcamp\.com\/album\/\S+$/i

/** A release to read: a search result, a pasted Bandcamp link, or that link's page as copied from
 * the user's own browser (when Bandcamp refuses Krill's requests). */
type Lookup = Pick<TagCandidate, 'source' | 'id' | 'url'> & { page?: string }

/** Find tags for an album (like MusicBee's Auto-Tag by Album): search MusicBrainz and pick a
 * release, or give a Bandcamp link. Picking it is the user's choice of values, so its plan applies straight
 * away with the toast (decision 129); it is still stored, logged and undoable. */
export function FindTagsDialog({
  albumId,
  artist,
  title,
  trackCount,
  open,
  onOpenChange,
}: {
  albumId: number
  artist: string
  title: string
  trackCount: number
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [q, setQ] = useState({ artist, album: title })
  const [art, setArt] = useState(true)
  const [link, setLink] = useState('')
  // A Bandcamp album Krill was refused, and the page the user pastes for it.
  const [blocked, setBlocked] = useState<string | null>(null)
  const [page, setPage] = useState('')
  const qc = useQueryClient()
  const search = useMutation({
    mutationFn: async (query: { artist: string; album: string }) => {
      const job = await waitForJob((await searchTags(albumId, query.artist, query.album)).id, 500)
      return job.result as unknown as TagSearchResult
    },
    onError: (e) => toast.error(e.message),
  })
  // Counts how often the dialog was closed: tags looked up before then are not applied after it.
  const closed = useRef(0)
  useEffect(() => {
    const count = closed
    if (open) return () => void count.current++
  }, [open])
  const use = useMutation({
    mutationFn: async (c: Lookup) => {
      const before = closed.current
      const job =
        c.source === 'musicbrainz'
          ? await lookupMusicBrainz(albumId, art, c.id)
          : await lookupBandcamp(albumId, c.url, art, c.page)
      const done = await waitForJob(job.id, 600)
      const r = (done.result ?? {}) as { plan_id?: number | null; unmatched_track_ids?: number[] }
      if (closed.current === before) return r
      if (r.plan_id) void rejectPlan(r.plan_id).catch(() => undefined)
      return null
    },
    onSuccess: (r) => {
      if (!r) return
      const missed = r.unmatched_track_ids?.length ?? 0
      if (r.plan_id) {
        onOpenChange(false)
        void applyInBackground(qc, r.plan_id, `Tagging “${title}”`)
      } else if (missed >= trackCount)
        toast.warning('No track matched this release, so there is nothing to suggest.')
      else if (missed)
        toast.warning(
          `${missed} of ${trackCount} tracks didn’t match this release; the rest already have these tags.`,
        )
      else toast.success('The album already has these tags.')
    },
    onError: (e, c) => {
      if (c.source === 'bandcamp' && !c.page && e.message.includes('browser check')) setBlocked(c.url)
      else toast.error(e.message)
    },
  })
  const submitLink = (e: FormEvent) => {
    e.preventDefault()
    const url = link.trim()
    if (ALBUM_LINK.test(url)) use.mutate({ source: 'bandcamp', id: url, url })
    else toast.error('Paste the address of a Bandcamp album page (https://….bandcamp.com/album/…).')
  }
  const { mutate } = search
  // Search as soon as the dialog opens, with the album's own tags.
  useEffect(() => {
    if (open) mutate({ artist, album: title })
  }, [open, artist, title, mutate])

  function submit(e: FormEvent) {
    e.preventDefault()
    search.mutate({ artist: q.artist.trim(), album: q.album.trim() })
  }
  const r = search.data
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <div>
          <DialogTitle>Find Tags</DialogTitle>
          <DialogDescription className="mt-1">
            Search MusicBrainz for this album, then pick the release that matches. Its tags are applied
            straight away, and can be undone.
          </DialogDescription>
        </div>
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-[13px] font-medium">
            Artist
            <Input value={q.artist} onChange={(e) => setQ({ ...q, artist: e.target.value })} />
          </label>
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-[13px] font-medium">
            Album
            <Input required value={q.album} onChange={(e) => setQ({ ...q, album: e.target.value })} />
          </label>
          <Button type="submit" disabled={search.isPending}>
            <Search aria-hidden="true" /> {search.isPending ? 'Searching…' : 'Search'}
          </Button>
        </form>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={art}
            onChange={(e) => setArt(e.target.checked)}
            className="size-4 accent-[var(--krill-accent)]"
          />
          Also suggest the release’s cover
        </label>
        <form onSubmit={submitLink} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-60 flex-1 flex-col gap-1 text-[13px] font-medium">
            Or tag from a Bandcamp link
            <Input
              type="url"
              value={link}
              placeholder="https://artist.bandcamp.com/album/…"
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
          <Button type="submit" variant="outline" disabled={use.isPending || !link.trim()}>
            {use.isPending && use.variables.id === link.trim() ? 'Reading…' : 'Use link'}
          </Button>
        </form>
        {blocked && (
          <section
            aria-label="Paste the Bandcamp page"
            className="flex flex-col gap-2 rounded-lg border-2 border-outline bg-surface-raised p-3 text-[13px]"
          >
            <p>
              Bandcamp is refusing Krill’s requests, so read the page in your own browser instead:{' '}
              <a href={blocked} target="_blank" rel="noreferrer noopener" className="underline">
                open the album
              </a>
              , view its source (Ctrl+U), select all (Ctrl+A), copy, and paste it here.
            </p>
            <textarea
              rows={4}
              aria-label="Album page source"
              value={page}
              onChange={(e) => setPage(e.target.value)}
              className="rounded-md border-2 border-outline bg-surface px-3 py-2 font-mono text-[12px]"
            />
            <Button
              className="self-end"
              disabled={use.isPending || !page.trim()}
              onClick={() => use.mutate({ source: 'bandcamp', id: blocked, url: blocked, page })}
            >
              {use.isPending ? 'Reading…' : 'Read page'}
            </Button>
          </section>
        )}
        {r &&
          Object.entries(r.errors).map(([k, msg]) => (
            <p key={k} className="text-[13px] text-muted-foreground">
              <span className="font-semibold">
                {k in SOURCE ? SOURCE[k as keyof typeof SOURCE] : 'Search'}:
              </span>{' '}
              {msg}
            </p>
          ))}
        {search.isPending && (
          <p className="text-muted-foreground">
            Searching MusicBrainz… It is often busy, so this can take up to a minute.
          </p>
        )}
        {r && !search.isPending && r.candidates.length === 0 && Object.keys(r.errors).length === 0 && (
          <p className="text-muted-foreground">
            Nothing found. Try a shorter album title or leave the artist out.
          </p>
        )}
        <ul aria-label="Releases found" className="flex flex-col gap-1.5">
          {r?.candidates.map((c) => {
            const fits = c.track_count === trackCount
            return (
              <li
                key={`${c.source}:${c.id}`}
                className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-2"
              >
                <CandidateCover url={c.cover_url} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold" title={c.title}>
                    {c.title}
                  </p>
                  <p className="truncate text-[13px]">{c.artist}</p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {[
                      SOURCE[c.source],
                      c.date,
                      c.country,
                      c.label,
                      c.format,
                      c.disc_count && c.disc_count > 1 ? `${c.disc_count} discs` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {c.track_count != null && (
                  <span
                    className={cn(
                      'shrink-0 rounded-full border-2 px-2 text-[12px] font-semibold',
                      fits ? 'border-outline bg-primary text-primary-foreground' : 'border-outline/50',
                    )}
                    title={fits ? 'Same number of tracks as this album' : `This album has ${trackCount}`}
                  >
                    {c.track_count} tracks
                  </span>
                )}
                <a
                  href={c.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="shrink-0 text-[12px] underline"
                  aria-label={`Open ${c.title} on ${SOURCE[c.source]}`}
                >
                  View
                </a>
                <Button
                  size="sm"
                  disabled={use.isPending}
                  onClick={() => use.mutate(c)}
                  aria-label={`Use ${c.title} by ${c.artist} from ${SOURCE[c.source]}`}
                >
                  {use.isPending && use.variables.id === c.id ? 'Reading…' : 'Use'}
                </Button>
              </li>
            )
          })}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

function CandidateCover({ url }: { url?: string | null }) {
  const [broken, setBroken] = useState(false)
  return url && !broken ? (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="size-12 shrink-0 rounded-sm border-2 border-outline bg-surface object-cover"
    />
  ) : (
    <span aria-hidden="true" className="size-12 shrink-0 rounded-sm border-2 border-outline bg-surface" />
  )
}
