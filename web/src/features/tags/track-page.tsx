import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ListEnd, ListStart, Play, Plus, X } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { Input } from '@/components/ui/input'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import {
  editTags,
  getSettings,
  getTrack,
  setPersonal,
  trackHistory,
  waitForJob,
  type TagChanges,
  type TrackDetail,
} from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { formatDuration } from '@/features/library/format'
import { playable, player } from '@/features/player'
import { writeTrackTags } from '@/features/plans/apply-toast'
import { HistoryList, useRefreshAfterWrite } from '@/features/tags/history-list'
import { LovedToggle, RatingControl } from '@/features/tags/rating'
import { TagInput } from '@/features/tags/tag-input'
import { isOwner, mayEdit } from '@/lib/profile'

/** The common fields, in form order. Numbers come from the parsed values, not raw tags. */
export const COMMON: { key: string; label: string; wide?: boolean; number?: boolean }[] = [
  { key: 'title', label: 'Title', wide: true },
  { key: 'artist', label: 'Artist', wide: true },
  { key: 'album', label: 'Album', wide: true },
  { key: 'albumartist', label: 'Album artist', wide: true },
  { key: 'genre', label: 'Genre' },
  { key: 'date', label: 'Date' },
  { key: 'tracknumber', label: 'Track', number: true },
  { key: 'tracktotal', label: 'Tracks', number: true },
  { key: 'discnumber', label: 'Disc', number: true },
  { key: 'disctotal', label: 'Discs', number: true },
  { key: 'composer', label: 'Composer', wide: true },
  { key: 'comment', label: 'Comment', wide: true },
]
const COMMON_KEYS = new Set(COMMON.map((f) => f.key))
// Owned by the ratings service or not text: never shown in the tag form.
const HIDDEN = /^(popm:.*|rating|loved|play_?count|skip_?count|last_?played|fmps_.*|lyrics)$/
const SEP = ';'

export const split = (text: string) =>
  text
    .split(SEP)
    .map((v) => v.trim())
    .filter(Boolean)

export function initialValues(t: TrackDetail): Record<string, string> {
  const numbers: Record<string, number | null | undefined> = {
    tracknumber: t.track_no,
    tracktotal: t.track_total,
    discnumber: t.disc_no,
    disctotal: t.disc_total,
  }
  const out: Record<string, string> = {}
  for (const f of COMMON) {
    out[f.key] = f.number ? String(numbers[f.key] ?? '') : (t.tags[f.key] ?? []).join(`${SEP} `)
  }
  for (const [k, v] of Object.entries(t.tags)) {
    if (!COMMON_KEYS.has(k) && !HIDDEN.test(k)) out[k] = v.join(`${SEP} `)
  }
  return out
}

/** Only fields whose values changed; an emptied field is removed from the file. */
export function diffTags(before: Record<string, string>, after: Record<string, string>): TagChanges {
  const changes: TagChanges = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = split(before[key] ?? '')
    const b = split(after[key] ?? '')
    if (a.join('\u0000') !== b.join('\u0000')) changes[key] = b.length ? b : null
  }
  return changes
}

export function TrackPage() {
  const id = Number(useParams().trackId)
  const track = useQuery({
    queryKey: ['track', id],
    queryFn: () => getTrack(id),
    enabled: Number.isInteger(id),
  })
  const history = useQuery({
    queryKey: ['track-history', id],
    queryFn: () => trackHistory(id),
    enabled: Number.isInteger(id),
  })
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })

  if (track.isPending) return <Notice title="Loading…" />
  if (track.isError) return <Notice title="Couldn’t load this track">{track.error.message}</Notice>
  const t = track.data
  const readOnly = settings.data?.read_only ?? true
  return (
    <>
      <BrowseHeader title={<span className="font-bold">{t.title ?? t.file_name}</span>} />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="flex gap-4 sm:gap-6">
          <Cover kind="track" id={t.has_art ? t.id : null} size={256} className="w-36 shrink-0 shadow-hard" />
          <div className="flex min-w-0 flex-col justify-end gap-2 wrap-anywhere">
            <p className="text-lg font-semibold">{t.artist ?? 'Unknown artist'}</p>
            <p className="text-muted-foreground">
              {t.album_id ? (
                <Link to={`/albums/${t.album_id}`} className="hover:underline">
                  {t.album}
                </Link>
              ) : (
                t.album
              )}
            </p>
            <p className="font-mono text-[12px] text-muted-foreground">
              {[t.format.toUpperCase(), formatDuration(t.duration), t.relative_path]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <PersonalControls track={t} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void player.playTracks([playable(t)])}>
                <Play aria-hidden="true" /> Play
              </Button>
              <Button variant="outline" size="sm" onClick={() => player.playNext([playable(t)])}>
                <ListStart aria-hidden="true" /> Play next
              </Button>
              <Button variant="outline" size="sm" onClick={() => player.add([playable(t)])}>
                <ListEnd aria-hidden="true" /> Add to queue
              </Button>
            </div>
          </div>
        </div>
        {/* Remount the form when the file's tags change, so it starts from what is on disk. */}
        <TagForm key={JSON.stringify(t.tags)} track={t} readOnly={readOnly} />
        <section className="mt-10" aria-label="History">
          <Fold title="History" count={history.data?.length}>
            {history.data ? (
              <HistoryList items={history.data} />
            ) : (
              <p className="text-muted-foreground">Loading…</p>
            )}
          </Fold>
        </section>
      </div>
    </>
  )
}

export function PersonalControls({ track }: { track: TrackDetail }) {
  const qc = useQueryClient()
  const refresh = useRefreshAfterWrite()
  const save = useMutation({
    mutationFn: async (body: { rating?: number | null; loved?: boolean }) => {
      const res = await setPersonal(track.id, body)
      qc.setQueryData<TrackDetail>(['track', track.id], (old) => old && { ...old, personal: res.values })
      if (res.job) await waitForJob(res.job.id)
      return res
    },
    onSuccess: (res) => {
      if (res.note) toast.info(res.note)
      refresh()
    },
    onError: (e) => {
      toast.error(e.message)
      refresh()
    },
  })
  const p = track.personal
  return (
    <div className="mt-2 flex flex-wrap items-center gap-4">
      <RatingControl
        value={p.rating}
        onChange={(rating) => save.mutate({ rating })}
        disabled={save.isPending}
      />
      <LovedToggle loved={p.loved} onChange={(loved) => save.mutate({ loved })} disabled={save.isPending} />
      <span className="text-[13px] text-muted-foreground">
        Played {p.play_count} {p.play_count === 1 ? 'time' : 'times'}
        {p.last_played && `, last on ${new Date(p.last_played).toLocaleDateString()}`}
      </span>
    </div>
  )
}

export function TagForm({
  track,
  readOnly,
  onSaved,
}: {
  track: TrackDetail
  readOnly: boolean
  onSaved?: () => void
}) {
  const qc = useQueryClient()
  const [initial] = useState(() => initialValues(track))
  const [values, setValues] = useState(initial)
  const [newField, setNewField] = useState({ name: '', value: '' })
  const id = useId()
  // A field typed under More Tags counts even before Add is pressed.
  const newName = newField.name.trim().toLowerCase().replace(/\s+/g, '_')
  const changes = diffTags(
    initial,
    newName && !(newName in values) ? { ...values, [newName]: newField.value } : values,
  )
  const dirty = Object.keys(changes).length > 0

  // The write runs in the corner toast like every tag change; a dialog closes once the server has
  // taken it, so a refused edit is still there to correct.
  const save = useMutation({
    mutationFn: (c: TagChanges) =>
      writeTrackTags(qc, `“${track.title ?? track.file_name}”`, async () => {
        const job = await editTags(track.id, c)
        onSaved?.()
        return job
      }),
  })

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (dirty) save.mutate(changes)
  }
  function addField() {
    if (!newName || newName in values) return
    setValues({ ...values, [newName]: newField.value })
    setNewField({ name: '', value: '' })
  }
  const set = (key: string) => (v: string) => setValues({ ...values, [key]: v })
  const custom = Object.keys(values).filter((k) => !COMMON_KEYS.has(k))

  return (
    <form onSubmit={onSubmit} className="mt-8 flex flex-col gap-5" aria-labelledby="tags-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="tags-heading" className="text-lg font-bold">
            Tags
          </h2>
          <p className="text-[13px] text-muted-foreground">
            Separate several values with “;”. Clearing a field removes it from the file.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setValues(initial)
              setNewField({ name: '', value: '' })
            }}
          >
            Reset
          </Button>
          <Button type="submit" disabled={!dirty || save.isPending || readOnly}>
            {save.isPending ? 'Saving…' : 'Save to file'}
          </Button>
        </div>
      </div>
      {readOnly && (
        <p
          role="note"
          className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] text-warning-foreground"
        >
          {isOwner() ? (
            <>
              Read-only mode is on, so tags cannot be saved. Turn it off in{' '}
              <Link to="/settings" className="font-semibold underline">
                Settings
              </Link>
              .
            </>
          ) : (
            `${mayEdit() ? 'Read-only mode is on' : 'Your profile may not change files'}, so tags cannot be saved. The owner can change that in Settings.`
          )}
        </p>
      )}

      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        {COMMON.map((f) => (
          <div key={f.key} className={f.wide ? 'col-span-2' : 'col-span-1'}>
            <label htmlFor={`${id}-${f.key}`} className="mb-1 block text-[13px] font-medium">
              {f.label}
              {changes[f.key] !== undefined && <span className="sr-only"> (changed)</span>}
            </label>
            <TagInput
              id={`${id}-${f.key}`}
              field={f.key}
              value={values[f.key] ?? ''}
              onValue={set(f.key)}
              inputMode={f.number ? 'numeric' : undefined}
              aria-invalid={f.number && /[^\d]/.test(values[f.key] ?? '') ? true : undefined}
              className={changes[f.key] !== undefined ? 'border-primary' : undefined}
            />
          </div>
        ))}
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 font-semibold">More Tags</legend>
        {custom.length === 0 && <p className="text-[13px] text-muted-foreground">No other tags.</p>}
        {custom.map((k) => (
          <div key={k} className="grid grid-cols-[minmax(8rem,14rem)_1fr_auto] items-center gap-2">
            <label htmlFor={`tag-${k}`} className="truncate font-mono text-[13px]" title={k}>
              {k}
            </label>
            <TagInput id={`tag-${k}`} field={k} value={values[k] ?? ''} onValue={set(k)} />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Clear ${k}`}
              onClick={() => setValues({ ...values, [k]: '' })}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        ))}
        <div className="grid grid-cols-[minmax(8rem,14rem)_1fr_auto] items-center gap-2">
          <Input
            aria-label="New field name"
            placeholder="Field name"
            value={newField.name}
            onChange={(e) => setNewField({ ...newField, name: e.target.value })}
          />
          <Input
            aria-label="New field value"
            placeholder="Value"
            value={newField.value}
            onChange={(e) => setNewField({ ...newField, value: e.target.value })}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addField}
            disabled={!newField.name.trim()}
          >
            <Plus aria-hidden="true" /> Add
          </Button>
        </div>
      </fieldset>
    </form>
  )
}
