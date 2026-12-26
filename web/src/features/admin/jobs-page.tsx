import type { Schemas } from '@krill/api-client'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { Segmented } from '@/components/ui/segmented'
import { call } from '@/features/auth/api'
import { formatBytes } from '@/features/downloads/api'
import { getClient } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { BackToSettings } from '@/features/settings/section'
import { PageHeader } from '@/features/browse/parts'

type AdminJob = Schemas['AdminJob']
type Filter = 'all' | 'problems' | 'running'

const api = () => getClient()
const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString() : '')
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['problems', 'With errors'],
  ['running', 'Running'],
]
const STATUS_STYLE: Record<string, string> = {
  failed: 'bg-destructive text-destructive-foreground',
  running: 'bg-primary text-primary-foreground',
}

/** The admin page (T13.6): background jobs and their errors, warnings and errors from the
 * server's logs, and storage use. */
export function JobsPage() {
  return (
    <>
      <PageHeader
        title="Jobs"
        actions={<BackToSettings />}
        description="Background work, problems the server logged, and disk use."
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <JobsSection />
        <LogSection />
        <StorageSection />
      </div>
    </>
  )
}

function SectionHead({
  id,
  title,
  onRefresh,
  busy,
}: {
  id: string
  title: string
  onRefresh: () => void
  busy: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id={id} className="text-lg font-bold">
        {title}
      </h2>
      <Button variant="outline" size="sm" onClick={onRefresh} disabled={busy}>
        <RefreshCw aria-hidden="true" /> Refresh
      </Button>
    </div>
  )
}

function JobsSection() {
  const [filter, setFilter] = useState<Filter>('all')
  const jobs = useQuery({
    queryKey: ['admin-jobs', filter],
    queryFn: () =>
      call(
        api().GET('/api/admin/jobs', {
          params: {
            query: {
              limit: 100,
              ...(filter === 'problems' ? { with_error: true } : {}),
              ...(filter === 'running' ? { status: 'running' as const } : {}),
            },
          },
        }),
      ),
    refetchInterval: 5000,
  })
  const counts = jobs.data?.counts ?? {}
  return (
    <section aria-labelledby="jobs-list" className="flex flex-col gap-3 border-b-2 border-outline p-6">
      <SectionHead
        id="jobs-list"
        title="Background Jobs"
        onRefresh={() => void jobs.refetch()}
        busy={jobs.isFetching}
      />
      <p className="font-mono text-[12px] text-muted-foreground" role="status">
        {Object.entries(counts)
          .map(([k, v]) => `${v.toLocaleString()} ${k}`)
          .join(' · ') || 'No jobs yet'}
      </p>
      <Segmented
        label="Show jobs"
        variant="accent"
        options={FILTERS.map(([value, label]) => ({ value, label }))}
        value={filter}
        onChange={setFilter}
      />
      {jobs.isError && <p className="text-sm">Couldn’t load jobs: {jobs.error.message}</p>}
      <ul aria-label="Jobs" className="flex flex-col">
        {jobs.data?.jobs.length === 0 && <li className="text-sm text-muted-foreground">Nothing here.</li>}
        {jobs.data?.jobs.map((j) => (
          <JobRow key={j.id} job={j} />
        ))}
      </ul>
    </section>
  )
}

function JobRow({ job }: { job: AdminJob }) {
  return (
    <li className="flex flex-col gap-1 border-b border-outline/20 py-2">
      <div className="flex items-center gap-3">
        <span className="font-mono text-[12px] text-muted-foreground">#{job.id}</span>
        <span className="font-semibold">{job.type}</span>
        <span
          className={cn(
            'rounded-sm border-2 border-outline px-1.5 font-mono text-[11px] uppercase',
            STATUS_STYLE[job.status],
          )}
        >
          {job.status}
        </span>
        <span className="ml-auto text-[13px] text-muted-foreground">
          {when(job.finished_at ?? job.started_at ?? job.created_at)}
        </span>
      </div>
      {job.error && (
        <p className="font-mono text-[12px] break-words">
          {job.status === 'queued' ? `Retrying (attempt ${job.attempts} of ${job.max_attempts}): ` : ''}
          {job.error}
        </p>
      )}
    </li>
  )
}

function LogSection() {
  const [level, setLevel] = useState<'warning' | 'error'>('error')
  const logs = useQuery({
    queryKey: ['admin-logs', level],
    queryFn: () => call(api().GET('/api/admin/logs', { params: { query: { level, limit: 200 } } })),
  })
  return (
    <section aria-labelledby="jobs-logs" className="flex flex-col gap-3 border-b-2 border-outline p-6">
      <SectionHead
        id="jobs-logs"
        title="Errors"
        onRefresh={() => void logs.refetch()}
        busy={logs.isFetching}
      />
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={level === 'warning'}
          onChange={(e) => setLevel(e.target.checked ? 'warning' : 'error')}
          className="size-4 accent-[var(--krill-accent)]"
        />
        Include warnings (for example slow queries)
      </label>
      <Fold title="Log entries" count={logs.data?.length}>
        <ul aria-label="Log entries" className="flex flex-col">
          {logs.data?.length === 0 && <li className="text-sm text-muted-foreground">No errors logged.</li>}
          {logs.data?.map((e, i) => (
            <li key={`${e.time}-${i}`} className="flex flex-col gap-1 border-b border-outline/20 py-2">
              <div className="flex flex-wrap items-center gap-3 text-[13px]">
                <span className="font-mono text-[11px] uppercase">{e.level}</span>
                <span className="font-semibold">{e.message}</span>
                <span className="text-muted-foreground">
                  {e.service} · {e.logger}
                  {e.job_id != null && ` · job #${e.job_id}`}
                </span>
                <span className="ml-auto text-muted-foreground">{when(e.time)}</span>
              </div>
              {e.detail && (
                <details>
                  <summary className="cursor-pointer text-[12px] text-muted-foreground">Details</summary>
                  <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-surface-raised p-2 font-mono text-[11px] whitespace-pre-wrap">
                    {e.detail}
                  </pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      </Fold>
    </section>
  )
}

function StorageSection() {
  const storage = useQuery({
    queryKey: ['admin-storage'],
    queryFn: () => call(api().GET('/api/admin/storage')),
  })
  const s = storage.data
  const rows: [string, string][] = s
    ? [
        ['Music library', `${formatBytes(s.library_bytes)} in ${s.library_tracks.toLocaleString()} tracks`],
        ['Database', formatBytes(s.database_bytes)],
        ...s.data.map((d): [string, string] => [
          `App data: ${d.name}`,
          `${formatBytes(d.bytes)} in ${d.files} files`,
        ]),
        ['Backups', `${formatBytes(s.backup_bytes)} in ${s.backup_files} files`],
        ...(s.data_free_bytes != null
          ? [['Free on the app data disk', formatBytes(s.data_free_bytes)] as [string, string]]
          : []),
        ...(s.backup_free_bytes != null
          ? [['Free in the backup folder', formatBytes(s.backup_free_bytes)] as [string, string]]
          : []),
      ]
    : []
  return (
    <section aria-labelledby="jobs-storage" className="flex flex-col gap-3 p-6">
      <SectionHead
        id="jobs-storage"
        title="Storage"
        onRefresh={() => void storage.refetch()}
        busy={storage.isFetching}
      />
      <dl className="grid max-w-2xl grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono text-[13px]">{v}</dd>
          </div>
        ))}
      </dl>
      {s && (
        <details className="max-w-2xl">
          <summary className="cursor-pointer text-sm text-muted-foreground">Largest Database Tables</summary>
          <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 font-mono text-[12px]">
            {s.tables.map((t) => (
              <div key={t.name} className="contents">
                <dt>{t.name}</dt>
                <dd>{formatBytes(t.bytes)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  )
}
