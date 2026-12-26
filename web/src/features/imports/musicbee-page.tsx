import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileUp, ListChecks } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Notice } from '@/features/browse/parts'
import {
  BUSY,
  deleteImport,
  finishImport,
  getImport,
  matchImport,
  planImport,
  uploadMusicBee,
  type ImportRun,
  type Policy,
} from '@/features/imports/api'
import { listRoots } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { getPlan } from '@/features/plans/api'
import { planDialog } from '@/features/plans/store'
import { PageHeader } from '@/features/browse/parts'

const STEPS = ['Upload', 'Folders', 'Matches', 'Review', 'Done']
const FIELD_LABELS: Record<string, string> = {
  rating: 'Ratings',
  loved: 'Loved',
  play_count: 'Play counts',
  skip_count: 'Skip counts',
  last_played: 'Last played',
}
const ACTIONS: Record<string, string> = {
  create: 'New',
  update: 'Updated',
  unchanged: 'No change',
  keep: 'Kept as is',
}

function stepOf(run: ImportRun | undefined): number {
  if (!run) return 0
  if (run.finish) return 4
  if (run.plan) return 3
  if (run.match) return 2
  return 1
}

/** MusicBee import wizard (T5.5): upload, map folders, confirm matches, review, finish. */
export function MusicBeeImportPage() {
  const [params, setParams] = useSearchParams()
  const id = Number(params.get('id')) || null
  const run = useQuery({
    queryKey: ['import', id],
    queryFn: () => getImport(id as number),
    enabled: id !== null,
    refetchInterval: (q) => (q.state.data && BUSY.has(q.state.data.status) ? 1000 : false),
  })
  const r = run.data
  const step = stepOf(r)
  const busy = !!r && BUSY.has(r.status)
  return (
    <>
      <PageHeader title="Import from MusicBee">
        <ol aria-label="Steps" className="flex flex-wrap gap-2 text-[13px]">
          {STEPS.map((s, i) => (
            <li
              key={s}
              aria-current={i === step ? 'step' : undefined}
              className={
                i === step
                  ? 'rounded-full border-2 border-outline bg-primary px-3 py-1 font-semibold text-primary-foreground'
                  : 'rounded-full border-2 border-transparent px-3 py-1 text-muted-foreground'
              }
            >
              {i + 1}. {s}
            </li>
          ))}
        </ol>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {id === null && <UploadStep onUploaded={(n) => setParams({ id: String(n) })} />}
        {id !== null && run.isPending && <Notice title="Loading…" />}
        {run.isError && <Notice title="Couldn’t load this import">{run.error.message}</Notice>}
        {r && busy && (
          <p role="status" className="text-lg font-semibold">
            Working… {r.status === 'uploaded' || r.status === 'analysing' ? 'reading the file' : r.status}
          </p>
        )}
        {r && r.status === 'failed' && (
          <div role="alert" className="flex flex-col items-start gap-3">
            <p className="text-lg font-semibold">This step failed</p>
            <p className="text-muted-foreground">{r.error}</p>
            <Button variant="outline" onClick={() => setParams({})}>
              Start again
            </Button>
          </div>
        )}
        {r && !busy && r.status !== 'failed' && (
          <>
            {step === 1 && <FoldersStep run={r} />}
            {step === 2 && <MatchesStep run={r} />}
            {step === 3 && <ReviewStep run={r} />}
            {step === 4 && <DoneStep run={r} />}
          </>
        )}
      </div>
    </>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex max-w-3xl flex-col gap-4">
      <h2 className="text-xl font-bold">{title}</h2>
      {children}
    </section>
  )
}

function UploadStep({ onUploaded }: { onUploaded: (id: number) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const upload = useMutation({
    mutationFn: () => uploadMusicBee(file as File),
    onSuccess: (r) => onUploaded(r.id),
    onError: (e) => toast.error(e.message),
  })
  function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (file) upload.mutate()
  }
  return (
    <Panel title="Upload Your MusicBee Library File">
      <p className="max-w-[65ch] text-muted-foreground">
        In MusicBee, turn on Edit › Preferences › Library › “export the library as an iTunes formatted xml
        file”, then upload <span className="font-mono">iTunes Music Library.xml</span>. Krill reads ratings,
        play and skip counts, last played, dates added, loved tracks and playlists. Nothing changes until you
        review it.
      </p>
      <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          Library file (.xml)
          <input
            type="file"
            accept=".xml,application/xml,text/xml"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="text-sm"
          />
        </label>
        <Button type="submit" disabled={!file || upload.isPending}>
          <FileUp aria-hidden="true" /> {upload.isPending ? 'Uploading…' : 'Upload'}
        </Button>
      </form>
    </Panel>
  )
}

function useRefresh(id: number) {
  const qc = useQueryClient()
  return (r: ImportRun) => qc.setQueryData(['import', id], r)
}

function FoldersStep({ run }: { run: ImportRun }) {
  const roots = useQuery({ queryKey: ['roots'], queryFn: listRoots })
  const prefixes = run.analysis?.prefixes ?? []
  const [chosen, setChosen] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      prefixes.map((p) => [p.prefix, p.suggested_root_id ? String(p.suggested_root_id) : '']),
    ),
  )
  const refresh = useRefresh(run.id)
  const go = useMutation({
    mutationFn: () =>
      matchImport(
        run.id,
        Object.entries(chosen)
          .filter(([, root]) => root)
          .map(([prefix, root]) => ({ prefix, root_id: Number(root) })),
      ),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  })
  const a = run.analysis
  return (
    <Panel title="Where Is MusicBee’s Music in Krill?">
      {a && (
        <p>
          The file lists {plural(a.tracks, 'track')} and {plural(a.playlists, 'playlist')}
          {a.without_location ? ` (${plural(a.without_location, 'track')} with no file, skipped)` : ''}.
        </p>
      )}
      {prefixes.length === 0 && <p className="text-muted-foreground">No file paths found.</p>}
      <ul className="flex flex-col gap-2">
        {prefixes.map((p) => (
          <li
            key={p.prefix}
            className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-outline px-4 py-3"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-sm">{p.prefix}</span>
              <span className="text-[13px] text-muted-foreground">{plural(p.count, 'track')}</span>
            </span>
            <Select
              aria-label={`Library folder for ${p.prefix}`}
              value={chosen[p.prefix] ?? ''}
              onChange={(e) => setChosen({ ...chosen, [p.prefix]: e.target.value })}
            >
              <option value="">Not in Krill</option>
              {roots.data?.map((root) => (
                <option key={root.id} value={root.id}>
                  {root.name}
                </option>
              ))}
            </Select>
          </li>
        ))}
      </ul>
      <div>
        <Button onClick={() => go.mutate()} disabled={go.isPending}>
          Match tracks
        </Button>
      </div>
    </Panel>
  )
}

function MatchesStep({ run }: { run: ImportRun }) {
  const m = run.match
  const [accepted, setAccepted] = useState<Set<string>>(() => new Set(run.accept_fuzzy))
  const [policy, setPolicy] = useState<Policy>((run.policy as Policy | null) ?? 'musicbee')
  const refresh = useRefresh(run.id)
  const go = useMutation({
    mutationFn: () => planImport(run.id, policy, [...accepted]),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  })
  if (!m) return null
  const toggle = (id: string) => {
    const next = new Set(accepted)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setAccepted(next)
  }
  return (
    <Panel title="Matches">
      <p role="status">
        {plural(m.matched_count, 'track')} matched by path,{' '}
        {plural(m.fuzzy_count, 'possible match', 'possible matches')} to confirm,{' '}
        {m.unmatched_count.toLocaleString()} not found.
      </p>
      {m.fuzzy.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-semibold">Matched by Artist, Album, Title and Length</legend>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAccepted(new Set(m.fuzzy.map((f) => f.id)))}
            >
              Use all
            </Button>
            <Button variant="outline" size="sm" onClick={() => setAccepted(new Set())}>
              Use none
            </Button>
          </div>
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border-2 border-outline p-2">
            {m.fuzzy.map((f) => (
              <li key={f.id}>
                <label className="flex items-start gap-2 px-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={accepted.has(f.id)}
                    onChange={() => toggle(f.id)}
                    className="mt-1 size-4 accent-[var(--krill-accent)]"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {f.artist} – {f.title}
                    </span>
                    <span className="block truncate font-mono text-[12px] text-muted-foreground">
                      {f.location} → {f.krill_path}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {m.unmatched.length > 0 && (
        <details className="rounded-lg border-2 border-outline p-3">
          <summary className="cursor-pointer font-semibold">
            Not Found ({m.unmatched_count.toLocaleString()})
          </summary>
          <ul className="mt-2 max-h-64 overflow-y-auto font-mono text-[12px]">
            {m.unmatched.map((u) => (
              <li key={u.id} className="truncate" title={u.location ?? undefined}>
                {u.location ?? `${u.artist ?? ''} – ${u.title ?? ''} (no file)`}
              </li>
            ))}
          </ul>
        </details>
      )}
      <fieldset className="flex flex-col gap-2 text-sm">
        <legend className="mb-1 font-semibold">When Krill Already Has a Value</legend>
        {(
          [
            ['musicbee', 'Use MusicBee’s values (best for a first import)'],
            ['krill', 'Keep Krill’s values; only fill in what is missing'],
            ['merge', 'Keep the higher play count and the latest last played; take MusicBee’s ratings'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name="policy"
              checked={policy === value}
              onChange={() => setPolicy(value)}
              className="size-4 accent-[var(--krill-accent)]"
            />
            {label}
          </label>
        ))}
        <p className="text-[13px] text-muted-foreground">
          An empty MusicBee value never clears one Krill has.
        </p>
      </fieldset>
      <div>
        <Button onClick={() => go.mutate()} disabled={go.isPending}>
          Work out changes
        </Button>
      </div>
    </Panel>
  )
}

function ReviewStep({ run }: { run: ImportRun }) {
  const p = run.plan
  const refresh = useRefresh(run.id)
  const plans = useQueries({
    queries: (p?.plan_ids ?? []).map((pid) => ({
      queryKey: ['plan', pid],
      queryFn: () => getPlan(pid),
      refetchInterval: 2000,
    })),
  })
  const finish = useMutation({
    mutationFn: () => finishImport(run.id),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  })
  if (!p) return null
  const pending = plans.filter((q) => q.data && ['draft', 'applying'].includes(q.data.status)).length
  return (
    <Panel title="Review">
      <p role="status">
        {plural(p.tracks, 'matched track')}: {plural(p.changes, 'track')} with values to change
        {p.conflicts ? `, ${plural(p.conflicts, 'value')} that differ from Krill’s` : ''}.
      </p>
      {p.changes > 0 && (
        <ul className="flex flex-wrap gap-2 text-[13px]">
          {Object.entries(p.by_field).map(([f, n]) => (
            <li key={f} className="rounded-full border-2 border-outline px-3 py-1">
              {FIELD_LABELS[f] ?? f}: {n.toLocaleString()}
            </li>
          ))}
        </ul>
      )}
      {p.plan_ids.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground">
            Ratings and statistics are saved as your storage settings say, so some may be written to files.
            Review and approve the changes first:
          </p>
          <ul className="flex flex-col gap-2">
            {plans.map((q, i) => (
              <li key={p.plan_ids[i]}>
                <Button
                  variant="outline"
                  onClick={() => planDialog.open({ kind: 'review', planId: p.plan_ids[i] })}
                >
                  <ListChecks aria-hidden="true" />
                  {q.data ? q.data.title : 'Changes'} (
                  {q.data?.status === 'draft' ? 'to review' : q.data?.status})
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Playlists and Dates Added</h3>
        <p className="text-muted-foreground">
          {plural(p.dates_added, 'date added', 'dates added')} to set. Playlists are saved in Krill; a name in
          use gets a number added.
        </p>
        {p.playlists.length > 0 && (
          <table className="w-full max-w-xl text-sm">
            <thead>
              <tr className="border-b-2 border-outline text-left text-[13px] text-muted-foreground">
                <th scope="col" className="py-1 font-medium">
                  Playlist
                </th>
                <th scope="col" className="py-1 font-medium">
                  Tracks found
                </th>
                <th scope="col" className="py-1 font-medium">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {p.playlists.map((pl, i) => (
                <tr key={i} className="border-b border-outline/20">
                  <td className="py-1">{pl.name}</td>
                  <td className="py-1 tabular-nums">
                    {pl.matched} of {pl.tracks}
                  </td>
                  <td className="py-1">{ACTIONS[pl.action]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => finish.mutate()} disabled={finish.isPending}>
          Import playlists and dates
        </Button>
        {pending > 0 && (
          <span className="text-[13px] text-muted-foreground">
            {plural(pending, 'plan')} still to review; you can finish them later from History.
          </span>
        )}
      </div>
    </Panel>
  )
}

function DoneStep({ run }: { run: ImportRun }) {
  const qc = useQueryClient()
  const [, setParams] = useSearchParams()
  const f = run.finish
  const forget = useMutation({
    mutationFn: () => deleteImport(run.id),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['import', run.id] })
      setParams({})
    },
    onError: (e) => toast.error(e.message),
  })
  if (!f) return null
  const counts = Object.entries(f.playlists)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ')
  return (
    <Panel title="Import Finished">
      <p role="status">
        {plural(f.dates_added, 'date added', 'dates added')} set. Playlists: {counts || 'none'}.
      </p>
      <p className="text-muted-foreground">
        Running the import again later only applies what changed in MusicBee since.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link to="/playlists">Open playlists</Link>
        </Button>
        <Button variant="outline" onClick={() => forget.mutate()}>
          Delete the uploaded file
        </Button>
      </div>
    </Panel>
  )
}
