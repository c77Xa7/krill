import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { Select } from '@/components/ui/select'
import { formatBytes } from '@/features/downloads/api'
import { plural } from '@/features/library/format'
import {
  createHealthFix,
  previewHealthFix,
  rejectPlan,
  startHealthLookup,
  type Finding,
  type FixAll,
  type LookupAll,
} from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { fieldName } from '@/features/tidy/api'

type LookupTag = NonNullable<LookupAll['fields']>[number]
type Choice = { id: FixAll['choice'] | 'musicbrainz' | 'bitrate'; label: string; hint?: string }
type Fix = { title: string; ask: string; choices: Choice[]; left?: string }

const MUSICBRAINZ: Choice = {
  id: 'musicbrainz',
  label: 'Look them up on MusicBrainz',
  hint: 'Krill asks once a second, so a big library takes a while. What it finds waits for your OK before any file changes.',
}

const FIXES: Partial<Record<Finding['kind'], Fix>> = {
  mixed_years: {
    title: 'Fix All Mixed Years',
    ask: 'Which year should each album keep?',
    choices: [
      { id: 'highest', label: 'The latest year' },
      { id: 'lowest', label: 'The earliest year' },
      { id: 'all', label: 'All of them', hint: 'Every track gets every year: 2018; 2021' },
    ],
  },
  mixed_genres: {
    title: 'Fix All Mixed Genres',
    ask: 'Which genre should each album keep?',
    choices: [
      { id: 'first', label: 'The first one', hint: 'The first genre of the album’s first track.' },
      { id: 'last', label: 'The last one', hint: 'The last genre to come up in the album’s track order.' },
      { id: 'all', label: 'All of them', hint: 'Every track gets every genre: Techno; House' },
    ],
  },
  mixed_compilation_flag: {
    title: 'Fix All Compilation Flags',
    ask: 'What should happen to the compilation flag on these albums?',
    choices: [
      { id: 'add', label: 'Add it to every track' },
      { id: 'remove', label: 'Remove it from every track' },
    ],
  },
  missing_track_number: {
    title: 'Fix All Missing Track Numbers',
    ask: 'Where should the track numbers come from?',
    left: 'have no usable number in their file name and stay as they are',
    choices: [
      { id: 'filename', label: 'The file names', hint: '“03 - Song.mp3” becomes track 3.' },
      MUSICBRAINZ,
    ],
  },
  duplicate: {
    title: 'Delete Duplicates',
    ask: 'Which copy of each track should stay?',
    left: 'have each copy on an album of its own and stay as they are',
    choices: [
      { id: 'bitrate', label: 'The one at the bitrate I want' },
      { id: 'higher', label: 'The higher quality file', hint: 'Lossless first, then the higher bitrate.' },
      { id: 'lower', label: 'The lower quality file', hint: 'Takes the least room.' },
    ],
  },
}

const BITRATES = [320, 256, 224, 192, 160, 128]

const TITLE_FROM_NAME: Choice = {
  id: 'filename',
  label: 'The file names',
  hint: '“03 - Song.mp3” becomes “Song”.',
}

/** Tags MusicBrainz can fill in. Other fields are filled in by hand. */
const LOOKED_UP = ['title', 'artist', 'albumartist', 'album', 'date', 'label', 'genre', 'discnumber', 'originaldate', 'catalognumber', 'barcode', 'media'] // prettier-ignore
/** Those and the track number, which has a section of its own. */
export const canLookUp = (field: string) => field === 'tracknumber' || LOOKED_UP.includes(field)

/** What to fix: every finding of `kind`, for missing_tag the tracks without `field`. */
export type FixTarget = { kind: Finding['kind']; field?: string }

function fixFor({ kind, field }: FixTarget): Fix | undefined {
  if (kind !== 'missing_tag') return FIXES[kind]
  if (field === 'tracknumber') return FIXES.missing_track_number
  if (!field || !LOOKED_UP.includes(field)) return undefined
  return {
    title: `Fill In Missing Tags: ${fieldName(field)}`,
    ask: `Where should the missing ${fieldName(field).toLowerCase()} come from?`,
    choices: field === 'title' ? [TITLE_FROM_NAME, MUSICBRAINZ] : [MUSICBRAINZ],
  }
}
export const canFixAll = (target: FixTarget) => !!fixFor(target)

export function HealthFixDialog({ target, onClose }: { target: FixTarget | null; onClose: () => void }) {
  // Kept while the dialog closes, so it does not empty on its way out.
  const [shown, setShown] = useState(target)
  if (target && target !== shown) setShown(target)
  const fix = shown && fixFor(shown)
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95dvh] max-w-xl overflow-y-auto">
        {shown && fix && (
          <FixForm key={shown.kind + (shown.field ?? '')} target={shown} fix={fix} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FixForm({ target, fix, onClose }: { target: FixTarget; fix: Fix; onClose: () => void }) {
  const qc = useQueryClient()
  const [choice, setChoice] = useState(fix.choices[0].id)
  const [across, setAcross] = useState(false)
  const [bitrate, setBitrate] = useState(320)
  const [otherwise, setOtherwise] = useState<'higher' | 'lower'>('higher')
  const kind = (target.field === 'tracknumber' ? 'missing_track_number' : target.kind) as FixAll['kind']
  const deletes = kind === 'duplicate'
  const lookup = choice === 'musicbrainz'
  const body = {
    kind,
    ...(choice === 'bitrate' ? { choice: otherwise, bitrate } : { choice }),
    across_albums: across,
  } as FixAll
  const preview = useQuery({
    queryKey: ['health-report', 'fix', body],
    queryFn: () => previewHealthFix(body),
    enabled: !lookup,
    staleTime: 0,
  })
  const p = lookup ? undefined : preview.data
  const start = useMutation({
    mutationFn: async () => {
      if (lookup) {
        const what = kind === 'missing_tag' ? 'missing_tag' : 'missing_track_number'
        const field = what === 'missing_tag' ? (target.field as LookupTag) : null
        qc.setQueryData(['health-lookup'], await startHealthLookup({ what, fields: field ? [field] : [] }))
        return null
      }
      const plan = await createHealthFix(body)
      // Deleting must do what this dialog said: the setting may have changed since.
      if (deletes && !!plan.options.permanent !== p?.permanent) {
        void rejectPlan(plan.id).catch(() => undefined)
        void preview.refetch()
        throw new Error('The trash setting has just changed. Read what happens to the files, then try again.')
      }
      return plan
    },
    onSuccess: (plan) => {
      onClose()
      if (plan) void applyInBackground(qc, plan.id, deletes ? 'Deleting duplicates' : fix.title)
    },
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    start.mutate()
  }
  const error = start.error ?? (lookup ? null : preview.error)
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div>
        <DialogTitle>{fix.title}</DialogTitle>
        <DialogDescription>
          {!deletes
            ? 'The changes are written to the files; you can undo them.'
            : p?.permanent
              ? 'The other copies are deleted for good: Krill’s trash is turned off in Settings, so undo cannot bring them back.'
              : 'The other copies move to Krill’s trash folder, and undo puts them back. A folder left with no audio goes too.'}
        </DialogDescription>
      </div>
      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2 text-[13px] font-medium">{fix.ask}</legend>
        {fix.choices.map((c) => (
          <label key={c.id} className="flex items-start gap-2 text-[13px]">
            <input
              type="radio"
              name="health-fix"
              checked={choice === c.id}
              onChange={() => setChoice(c.id)}
              className="mt-0.5 size-4 shrink-0 accent-[var(--krill-accent)]"
            />
            <span>
              {c.label}
              {c.hint && <span className="block text-muted-foreground">{c.hint}</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {choice === 'bitrate' && (
        <div className="grid gap-3 rounded-lg border-2 border-outline p-3 text-[13px]">
          <label className="flex items-center justify-between gap-3 font-medium">
            Bitrate I want
            <Select className="w-auto" value={bitrate} onChange={(e) => setBitrate(Number(e.target.value))}>
              {BITRATES.map((b) => (
                <option key={b} value={b}>
                  {b} kbps
                </option>
              ))}
            </Select>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium">When no copy has it</span>
            <Segmented
              label="When no copy has it"
              value={otherwise}
              onChange={setOtherwise}
              options={[
                { value: 'higher', label: 'Go higher' },
                { value: 'lower', label: 'Go lower' },
              ]}
            />
          </div>
          <p className="text-muted-foreground">
            {otherwise === 'higher'
              ? `Keeps the nearest copy above ${bitrate} kbps, and lossless (FLAC) only when nothing else is above it. With none above, the nearest below.`
              : `Keeps the nearest copy below ${bitrate} kbps, even when the other copy is lossless (FLAC). With none below, the nearest above.`}
          </p>
        </div>
      )}
      {deletes && (
        <label className="flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={across}
            onChange={(e) => setAcross(e.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-[var(--krill-accent)]"
          />
          <span>
            Also when the copies are on different albums
            <span className="block text-muted-foreground">
              A song that is on its album and on a compilation is then deleted from one of them, which leaves
              that album incomplete.
            </span>
          </span>
        </label>
      )}
      {!lookup && (
        <div className="flex flex-col gap-1 text-[13px]" role="status">
          {preview.isPending && 'Counting…'}
          {p && (
            <>
              <span className="font-semibold">
                {p.tracks
                  ? `${deletes ? 'Deletes' : 'Changes'} ${plural(p.tracks, 'file')}` +
                    (p.albums ? ` on ${plural(p.albums, 'album')}` : '') +
                    (deletes ? ` (${formatBytes(p.bytes)})` : '')
                  : 'There is nothing this would change.'}
              </span>
              {p.left > 0 && fix.left && (
                <span className="text-muted-foreground">
                  {plural(p.left, deletes ? 'track' : 'file')} {fix.left}.
                </span>
              )}
              {p.in_playlists > 0 && (
                <span className="rounded-md bg-warning px-2 py-1 font-medium text-warning-foreground">
                  {plural(p.in_playlists, 'of these files is', 'of these files are')} in a playlist and will
                  leave it.
                </span>
              )}
              {p.more && (
                <span className="text-muted-foreground">
                  This is as many as one go can take. Run it again for the rest.
                </span>
              )}
              {p.examples.length > 0 && (
                <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[12px] text-muted-foreground">
                  {p.examples.map((e) => (
                    <li key={e} className="break-words">
                      {e}
                    </li>
                  ))}
                  {p.tracks > p.examples.length && <li>…</li>}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={deletes ? 'destructive' : 'default'}
          disabled={start.isPending || (!lookup && !p?.tracks)}
        >
          {lookup ? 'Look up' : !deletes ? 'Apply' : p?.permanent ? 'Delete for Good' : 'Delete'}
        </Button>
      </div>
    </form>
  )
}

/** Several missing tags at once, from MusicBrainz: each album is looked up once for all of them. */
export function FillInDialog({ missing, onClose }: { missing: Record<string, number>; onClose: () => void }) {
  const qc = useQueryClient()
  const [fields, setFields] = useState(() => Object.keys(missing))
  const start = useMutation({
    mutationFn: () => startHealthLookup({ what: 'missing_tag', fields: fields as LookupTag[] }),
    onSuccess: (job) => {
      qc.setQueryData(['health-lookup'], job)
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[95dvh] max-w-xl overflow-y-auto">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            start.mutate()
          }}
          className="flex flex-col gap-4"
        >
          <div>
            <DialogTitle>Fill In from MusicBrainz</DialogTitle>
            <DialogDescription>
              Krill looks each album up once for all the tags you tick, at one request a second. It only fills
              in what a track lacks, and what it finds waits for your OK before any file changes.
            </DialogDescription>
          </div>
          <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2 text-[13px] font-medium">Which missing tags?</legend>
            {Object.entries(missing).map(([f, n]) => (
              <label key={f} className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={fields.includes(f)}
                  onChange={(e) =>
                    setFields(e.target.checked ? [...fields, f] : fields.filter((x) => x !== f))
                  }
                  className="size-4 shrink-0 accent-[var(--krill-accent)]"
                />
                {fieldName(f)}
                <span className="text-muted-foreground">{plural(n, 'track')}</span>
              </label>
            ))}
          </fieldset>
          {start.error && (
            <p role="alert" className="text-[13px] text-destructive">
              {start.error.message}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!fields.length || start.isPending}>
              Look up
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
