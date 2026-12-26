import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Music4, Pencil, RefreshCw, Trash2, Wrench } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import { getSettings, putSettings, type LibrarySettings } from '@/features/library/api'
import { formatDuration, plural } from '@/features/library/format'
import { getHealthReport, startHealthLookup, type Finding, type LookupAll } from '@/features/plans/api'
import {
  FillInDialog,
  HealthFixDialog,
  canFixAll,
  canLookUp,
  type FixTarget,
} from '@/features/plans/health-fix-dialog'
import { ByHandDialog } from '@/features/plans/by-hand-dialog'
import { LookupProgress, useHealthLookup } from '@/features/plans/health-lookup'
import { planDialog } from '@/features/plans/store'
import { RequiredTags } from '@/features/settings/required-tags'
import { mayDelete, useIsOwner } from '@/lib/profile'
import { toast } from '@/lib/toast'

type Kind = Finding['kind']

const SECTIONS: { kind: Kind; title: string; hint?: string; none?: string }[] = [
  { kind: 'album_artist_spelling', title: 'Album Artist Spellings', hint: 'One album split by spelling.' },
  { kind: 'mixed_years', title: 'Mixed Years in an Album' },
  { kind: 'mixed_genres', title: 'Mixed Genres in an Album' },
  { kind: 'mixed_compilation_flag', title: 'Compilation Flag on Some Tracks Only' },
  { kind: 'missing_tag', title: 'Missing Tags', none: 'No track lacks any of the tags you check.' },
  { kind: 'missing_track_number', title: 'Missing Track Numbers' },
  {
    kind: 'missing_tracks',
    title: 'Missing Tracks, by Number',
    hint: 'Numbers left out between 1 and the highest track number an album has: with tracks 2, 4 and 5, tracks 1 and 3 are missing. Tracks after the highest number are not found this way, as Krill cannot know they exist.',
  },
  {
    kind: 'missing_tracks_musicbrainz',
    title: 'Missing Tracks, by MusicBrainz',
    hint: 'Compares each album with its exact match on MusicBrainz: same title and artist, and your tracks on it.',
    none: 'No missing tracks on the albums checked so far.',
  },
  { kind: 'missing_art', title: 'Missing Cover Art' },
  {
    kind: 'duplicate',
    title: 'Duplicates',
    hint: 'Files with identical audio, and the same track of an album in more than one file.',
  },
  { kind: 'scan_error', title: 'Files That Could Not Be Read' },
]

function openFix(f: Finding) {
  const fix = f.fix
  if (!fix) return
  const target = { track_ids: fix.track_ids }
  const label = f.summary
  if (fix.kind === 'art') planDialog.open({ kind: 'art', target, label })
  else planDialog.open({ kind: 'batch', target, label, ops: fix.ops ?? [] })
}

/** Library health (T4.7): findings by kind, folded; one or all of a kind can be fixed. */
export function HealthPage() {
  const qc = useQueryClient()
  const report = useQuery({ queryKey: ['health-report'], queryFn: getHealthReport })
  const findings = report.data?.findings ?? []
  const [fixing, setFixing] = useState<FixTarget | null>(null)
  const [byHand, setByHand] = useState<Finding | null>(null)
  const [filling, setFilling] = useState<Record<string, number> | null>(null)
  const lookup = useHealthLookup()
  const owner = useIsOwner()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  const checked = settings.data?.health_required_fields ?? []
  const missing = report.data?.missing ?? {}
  const setChecked = useMutation({
    mutationFn: (fields: string[]) => putSettings({ health_required_fields: fields }),
    // At once, so a second tag pressed before the answer is added to the first.
    onMutate: (fields) =>
      qc.setQueryData<LibrarySettings>(
        ['library-settings'],
        (s) => s && { ...s, health_required_fields: fields },
      ),
    onError: (e) => toast.error(e.message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['library-settings'] })
      void qc.invalidateQueries({ queryKey: ['health-report'], exact: true })
    },
  })
  const check = useMutation({
    mutationFn: (albumId: number | null) =>
      startHealthLookup({ what: 'missing_tracks', fields: [], album_id: albumId } satisfies LookupAll),
    onSuccess: (job) => qc.setQueryData(['health-lookup'], job),
    onError: (e) => toast.error(e.message),
  })
  const checking = !!lookup || check.isPending

  function actions(kind: Kind): ReactNode {
    if (kind === 'missing_tracks_musicbrainz')
      return (
        <Button variant="outline" size="sm" disabled={checking} onClick={() => check.mutate(null)}>
          <Music4 aria-hidden="true" /> Check albums on MusicBrainz
        </Button>
      )
    if (kind === 'missing_tag') {
      const known = checked.filter((f) => canLookUp(f) && missing[f] > 0)
      return (
        <div className="flex flex-col items-start gap-3">
          {owner && settings.data && (
            <>
              <p className="text-[13px] text-muted-foreground">
                Pick the tags every track should have. The number is how many tracks lack it.
              </p>
              <RequiredTags fields={checked} onChange={(f) => setChecked.mutate(f)} missing={missing} />
            </>
          )}
          {known.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={checking}
              onClick={() => setFilling(Object.fromEntries(known.map((f) => [f, missing[f]])))}
            >
              <Music4 aria-hidden="true" /> Fill in from MusicBrainz…
            </Button>
          )}
        </div>
      )
    }
    if (!canFixAll({ kind }) || (kind === 'duplicate' && !mayDelete())) return null
    return (
      <Button variant="outline" size="sm" onClick={() => setFixing({ kind })}>
        {kind === 'duplicate' ? <Trash2 aria-hidden="true" /> : <Wrench aria-hidden="true" />}
        {kind === 'duplicate' ? 'Delete duplicates…' : 'Fix all…'}
      </Button>
    )
  }

  return (
    <>
      <BrowseHeader title={<span className="font-bold">Health</span>} />
      <div
        role="toolbar"
        aria-label="Health"
        className="flex items-center gap-2 border-b-2 border-outline px-6 py-3"
      >
        <Button variant="outline" size="sm" onClick={() => report.refetch()} disabled={report.isFetching}>
          <RefreshCw aria-hidden="true" /> {report.isFetching ? 'Checking…' : 'Check again'}
        </Button>
        {report.data && (
          <span className="text-[13px] text-muted-foreground" role="status">
            {findings.length ? plural(findings.length, 'finding') : 'No problems found'}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {lookup && <LookupProgress key={lookup.id} job={lookup} />}
        {report.isPending && <Notice title="Checking the library…" />}
        {report.isError && <Notice title="Couldn’t check the library">{report.error.message}</Notice>}
        <div className="flex flex-col gap-3">
          {report.data &&
            SECTIONS.map(({ kind, title, hint, none }) => {
              const items = findings.filter((f) => f.kind === kind)
              if (!items.length && !none) return null
              const total = report.data.counts[kind] ?? items.length
              return (
                <Fold key={kind} title={title} count={total}>
                  {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
                  <div className="my-2 empty:hidden">{actions(kind)}</div>
                  {!items.length && <p className="text-[13px]">{none}</p>}
                  <ul className="flex flex-col">
                    {items.map((f, i) => (
                      <FindingRow
                        key={i}
                        f={f}
                        onFixAll={setFixing}
                        onByHand={setByHand}
                        onCheck={checking ? undefined : (id) => check.mutate(id)}
                      />
                    ))}
                  </ul>
                  {total > items.length && (
                    <p className="pt-2 text-[13px] text-muted-foreground">
                      The first {items.length.toLocaleString()} of {total.toLocaleString()} are shown.
                    </p>
                  )}
                </Fold>
              )
            })}
        </div>
      </div>
      {byHand && <ByHandDialog finding={byHand} onClose={() => setByHand(null)} />}
      {filling && <FillInDialog missing={filling} onClose={() => setFilling(null)} />}
      <HealthFixDialog target={fixing} onClose={() => setFixing(null)} />
    </>
  )
}

type Listed = { disc: number; number: number; title: string; length?: number | null }

function FindingRow({
  f,
  onFixAll,
  onByHand,
  onCheck,
}: {
  f: Finding
  onByHand: (f: Finding) => void
  onFixAll: (t: FixTarget) => void
  onCheck?: (albumId: number) => void
}) {
  const detail = (f.detail ?? {}) as {
    field?: string
    error?: string
    url?: string
    files?: { path: string; quality: string }[]
    tracks?: Listed[]
  }
  const all: FixTarget | null = f.kind === 'missing_tag' ? { kind: f.kind, field: detail.field } : null
  const fillIn = all && canFixAll(all)
  const discs = new Set(detail.tracks?.map((t) => t.disc)).size > 1
  return (
    <li className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 border-b border-outline/20 py-2 last:border-b-0">
      <span className="min-w-0 flex-1 basis-48">
        <span className="block text-[14px] break-words">
          {f.album_id ? (
            <Link to={`/albums/${f.album_id}`} className="hover:underline">
              {f.summary}
            </Link>
          ) : (
            f.summary
          )}
        </span>
        {detail.files?.map((x) => (
          <span key={x.path} className="block font-mono text-[12px] break-all text-muted-foreground">
            {x.path} <span className="font-semibold whitespace-nowrap">{x.quality}</span>
          </span>
        ))}
        {detail.tracks?.map((t) => (
          <span key={`${t.disc}-${t.number}`} className="block text-[13px] text-muted-foreground">
            {discs && `${t.disc}-`}
            {t.number}. {t.title}
            {t.length ? ` (${formatDuration(t.length / 1000)})` : ''}
          </span>
        ))}
        {f.kind === 'scan_error' && (
          <span className="block text-[12px] break-words text-muted-foreground">{detail.error}</span>
        )}
      </span>
      {detail.url && (
        <Button variant="ghost" size="sm" asChild>
          <a href={detail.url} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden="true" /> MusicBrainz
          </a>
        </Button>
      )}
      {detail.url && (
        <Button
          variant="outline"
          size="sm"
          disabled={!onCheck}
          onClick={() => f.album_id && onCheck?.(f.album_id)}
        >
          Check again
        </Button>
      )}
      {f.fix && (
        <Button variant="outline" size="sm" onClick={() => (all ? onByHand(f) : openFix(f))}>
          {all ? <Pencil aria-hidden="true" /> : <Wrench aria-hidden="true" />}{' '}
          {all ? 'Fix by hand…' : 'Fix…'}
        </Button>
      )}
      {fillIn && (
        <Button variant="outline" size="sm" onClick={() => onFixAll(all)}>
          <Wrench aria-hidden="true" /> Fix all…
        </Button>
      )}
    </li>
  )
}
