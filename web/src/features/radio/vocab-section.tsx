import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Input } from '@/components/ui/input'
import { plural } from '@/features/library/format'
import { applyInBackground } from '@/features/plans/apply-toast'
import {
  addTerm,
  deleteTerm,
  rebuildGenres,
  renameTerm,
  type Term,
  type TermKind,
} from '@/features/radio/api'
import { inUse, useTerms } from '@/features/radio/terms'
import { Section } from '@/features/settings/section'
import { useUserSettings } from '@/features/tracks/columns'
import { putUserSetting } from '@/lib/user-settings'

const KINDS: { kind: TermKind; label: string }[] = [
  { kind: 'genre', label: 'Genres' },
  { kind: 'mood', label: 'Moods' },
  { kind: 'style', label: 'Styles' },
]

function uses(t: Pick<Term, 'tracks' | 'stations' | 'mixes'>): string {
  return (
    [
      t.tracks ? plural(t.tracks, 'track') : null,
      t.stations ? plural(t.stations, 'station') : null,
      t.mixes ? plural(t.mixes, 'mix', 'mixes') : null,
    ]
      .filter(Boolean)
      .join(', ') || 'Not used'
  )
}

/** The genre list the issue rule and the genre boxes go by: the user's own, or MusicBrainz's (server/app/radio/vocab.py). */
const GENRE_LIST = 'ui.genre_list'
type GenreList = 'own' | 'musicbrainz'

function useGenreList() {
  const qc = useQueryClient()
  const list: GenreList = useUserSettings().data?.[GENRE_LIST] === 'musicbrainz' ? 'musicbrainz' : 'own'
  const save = useMutation({
    mutationFn: (next: GenreList) => putUserSetting(GENRE_LIST, next),
    onMutate: async (next) => {
      // A settings read already on its way would put the old choice back.
      await qc.cancelQueries({ queryKey: ['user-settings'] })
      qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [GENRE_LIST]: next }))
    },
    onError: (e) => {
      toast.error(`Couldn’t save the genre list: ${e.message}`)
      void qc.invalidateQueries({ queryKey: ['user-settings'] })
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['vocab'] })
      await qc.invalidateQueries({ queryKey: ['tag-suggest'] })
      await qc.invalidateQueries({ queryKey: ['album-flags'] })
    },
  })
  return [list, save.mutate] as const
}

/** One list of genres, moods and styles for radio stations and mixes; genres also show the
 * music library's own, read from its files. */
export function VocabSection() {
  const [kind, setKind] = useState<TermKind>('genre')
  const [list, setList] = useGenreList()
  return (
    <Section
      folded
      title="Genres, Moods and Styles"
      description="Shared by radio stations and mixes. Genres are your music files’ own, in the spelling most tracks use, plus any you add. Renaming changes it everywhere: stations, mixes and the files, where only that value changes."
    >
      <Segmented
        label="List"
        variant="accent"
        options={KINDS.map((k) => ({ value: k.kind, label: k.label }))}
        value={kind}
        onChange={setKind}
      />
      {kind === 'genre' && (
        <div className="flex flex-col items-start gap-2">
          <Segmented
            size="sm"
            label="Genre list"
            options={[
              { value: 'own', label: 'Your own list' },
              { value: 'musicbrainz', label: 'MusicBrainz’s list' },
            ]}
            value={list}
            onChange={setList}
          />
          <p className="text-[13px] text-muted-foreground">
            {list === 'own' ? (
              'Genre boxes suggest the genres in this list. Issue Flags marks albums with a genre that is not in it. “Rebuild from library” adds every genre on your tracks.'
            ) : (
              <>
                Genre boxes suggest{' '}
                <a
                  href="https://musicbrainz.org/genres"
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline"
                >
                  MusicBrainz’s genres
                </a>
                , about 2,200. Issue Flags marks albums with a genre that is not one of them. Capital letters
                don’t matter, other spelling does: “Drum & Bass” is “drum and bass” there. Your own list is
                kept.
              </>
            )}
          </p>
        </div>
      )}
      <TermEditor key={kind} kind={kind} musicbrainz={kind === 'genre' && list === 'musicbrainz'} />
      {kind === 'genre' && list === 'own' && <RebuildGenres />}
    </Section>
  )
}

/** Settings: the genre list made again from what the library, stations and mixes use. */
function RebuildGenres() {
  const qc = useQueryClient()
  const run = useMutation({
    mutationFn: async () => {
      const p = await rebuildGenres(false)
      if (!p.removed.length && !p.added.length) return 'The genre list already matches your library.'
      const list = (names: string[]) => names.slice(0, 12).join(', ') + (names.length > 12 ? ', …' : '')
      const ask = [
        'Make the genre list again from your library?',
        p.removed.length
          ? `Remove ${plural(p.removed.length, 'genre')} nothing uses: ${list(p.removed)}.`
          : '',
        p.added.length ? `Add ${plural(p.added.length, 'genre')} from your tracks: ${list(p.added)}.` : '',
        'Stations, mixes and files keep their genres.',
      ]
      if (!confirm(ask.filter(Boolean).join('\n\n'))) return null
      const done = await rebuildGenres(true)
      await qc.invalidateQueries({ queryKey: ['vocab'] })
      await qc.invalidateQueries({ queryKey: ['tag-suggest'] })
      await qc.invalidateQueries({ queryKey: ['album-flags'] })
      return `Genre list rebuilt: ${plural(done.removed.length, 'genre')} removed, ${done.added.length} added.`
    },
    onSuccess: (msg) => msg && toast.success(msg),
    onError: (e) => toast.error(e.message),
  })
  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="outline" size="sm" disabled={run.isPending} onClick={() => run.mutate()}>
        <RefreshCw aria-hidden="true" /> Rebuild from library…
      </Button>
      <p className="text-[12px] text-muted-foreground">
        Clears the genres nothing uses and adds every genre on your tracks, so the list is what is in your
        library now.
      </p>
    </div>
  )
}

/** `musicbrainz`: that list is not the user's to change, so this shows the genres in use, those it
 * lacks first, and then the rest of it. */
function TermEditor({ kind, musicbrainz }: { kind: TermKind; musicbrainz: boolean }) {
  const qc = useQueryClient()
  const terms = useTerms(kind)
  const [search, setSearch] = useState('')
  const rank = (t: Term) => (!inUse(t) ? 2 : t.listed ? 1 : 0)
  const all = musicbrainz
    ? terms.data?.filter((t) => t.listed || inUse(t)).sort((a, b) => rank(a) - rank(b))
    : terms.data
  const shown = all?.filter((t) => t.name.toLowerCase().includes(search.trim().toLowerCase()))
  const [name, setName] = useState('')
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['vocab'] })
    await qc.invalidateQueries({ queryKey: ['tag-suggest'] })
  }
  const refreshAll = async () => {
    await refresh()
    await qc.invalidateQueries({ queryKey: ['radio'] })
    await qc.invalidateQueries({ queryKey: ['mixes'] })
  }
  const add = useMutation({
    mutationFn: () => addTerm(kind, name),
    onSuccess: async () => {
      setName('')
      await refresh()
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: async (t: Term) => {
      if (t.id == null) return
      if ((t.stations || t.mixes) && !confirm(`Remove “${t.name}” from ${uses(t)}?`)) return
      await deleteTerm(t.id)
    },
    onSuccess: refreshAll,
    onError: (e) => toast.error(e.message),
  })
  function onAdd(e: FormEvent) {
    e.preventDefault()
    if (name.trim()) add.mutate()
  }
  return (
    <div className="flex flex-col gap-3">
      {!musicbrainz && (
        <form onSubmit={onAdd} className="flex gap-2">
          <Input
            aria-label={`New ${kind}`}
            placeholder={`New ${kind}`}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            className="flex-1"
          />
          <Button type="submit" variant="outline" disabled={!name.trim() || add.isPending}>
            <Plus aria-hidden="true" /> Add
          </Button>
        </form>
      )}
      {terms.isPending && <p className="text-muted-foreground">Loading…</p>}
      {kind === 'genre' && !!all?.length && (
        <Input
          type="search"
          aria-label="Search genres"
          placeholder="Search genres"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {shown?.length === 0 && (
        <p className="text-muted-foreground">{all?.length ? 'No genre matches.' : 'None yet.'}</p>
      )}
      <ul aria-label={`${kind} list`} className="flex max-h-[50dvh] flex-col overflow-y-auto">
        {shown?.map((t) =>
          musicbrainz && !inUse(t) ? (
            // Two thousand of these: no buttons, and drawn only when scrolled to.
            <li
              key={t.name}
              className="border-b-2 border-outline/30 py-1.5 font-medium [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto] last:border-b-0"
            >
              {t.name}
            </li>
          ) : (
            <TermRow
              key={`${t.id}-${t.name}`}
              term={t}
              onRenamed={refreshAll}
              onDelete={musicbrainz ? undefined : () => remove.mutate(t)}
            />
          ),
        )}
      </ul>
    </div>
  )
}

function TermRow({
  term,
  onRenamed,
  onDelete,
}: {
  term: Term
  onRenamed: () => void
  onDelete?: () => void
}) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(term.name)
  const rename = useMutation({
    // Count first and confirm; then stations and mixes change at once and the files in the background.
    mutationFn: async () => {
      const to = name.trim()
      const what = `Rename “${term.name}” to “${to}”`
      const n = await renameTerm(term.kind, term.name, to, false)
      const files = n.tracks ? ' The files change too; you can undo that from History.' : ''
      if (n.tracks + n.stations + n.mixes && !confirm(`${what} on ${uses(n)}?${files}`)) return false
      const out = await renameTerm(term.kind, term.name, to, true)
      if (out.plan) void applyInBackground(qc, out.plan.id, what)
      return true
    },
    onSuccess: (done) => {
      if (!done) return
      setEditing(false)
      onRenamed()
    },
    onError: (e) => toast.error(e.message),
  })
  return (
    <li className="flex items-center gap-2 border-b-2 border-outline/30 py-1.5 last:border-b-0">
      {editing ? (
        <form
          className="flex flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) rename.mutate()
          }}
        >
          <Input
            size="sm"
            aria-label={`Rename ${term.name}`}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            className="flex-1"
          />
          <Button type="submit" size="icon-sm" variant="ghost" aria-label="Save name">
            <Check aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Cancel"
            onClick={() => setEditing(false)}
          >
            <X aria-hidden="true" />
          </Button>
        </form>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate font-medium">{term.name}</span>
          {!term.listed && (
            <span className="rounded-full border-2 border-outline bg-warning px-1.5 text-[11px] leading-4 whitespace-nowrap text-warning-foreground">
              Not in the list
            </span>
          )}
          <span className="text-[12px] whitespace-nowrap text-muted-foreground">{uses(term)}</span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Rename ${term.name}`}
            onClick={() => setEditing(true)}
          >
            <Pencil aria-hidden="true" />
          </Button>
          {term.id != null && onDelete && (
            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${term.name}`} onClick={onDelete}>
              <Trash2 aria-hidden="true" />
            </Button>
          )}
        </>
      )}
    </li>
  )
}
