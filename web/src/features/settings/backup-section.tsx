import type { Schemas } from '@krill/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Fold } from '@/components/ui/fold'
import { Select } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { call } from '@/features/auth/api'
import { formatBytes } from '@/features/downloads/api'
import { Section } from '@/features/settings/section'
import { getClient } from '@/lib/connection'

type BackupSettings = Schemas['BackupSettings']

const api = () => getClient()
const getStatus = () => call(api().GET('/api/backups'))
const when = (s: string) => new Date(s).toLocaleString()

/** T13.1: nightly database backups into the backup folder, their status, and "Back up now". */
export function BackupSection() {
  const qc = useQueryClient()
  const status = useQuery({
    queryKey: ['backups'],
    queryFn: getStatus,
    refetchInterval: (q) =>
      q.state.data?.last_job && ['queued', 'running'].includes(q.state.data.last_job.status) ? 2000 : false,
  })
  const now = useMutation({
    mutationFn: () => call(api().POST('/api/backups')),
    onSuccess: () => {
      toast.success('Backup started')
      void qc.invalidateQueries({ queryKey: ['backups'] })
    },
    onError: (e) => toast.error(e.message),
  })
  const s = status.data
  const last = s?.last_job
  return (
    <Section
      title="Backups"
      description="Every night Krill saves a copy of its database and an export of the change log to the backup folder (BACKUP_PATH in .env). Keep that folder in your normal Windows backups. docs/backups.md explains how to restore."
    >
      {s && (
        <>
          {!s.folder_ok && (
            <p
              role="alert"
              className="max-w-xl rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] font-medium text-warning-foreground"
            >
              No backup folder is mounted, so backups fail. Set BACKUP_PATH in .env and restart Krill.
            </p>
          )}
          <dl className="grid max-w-xl grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Last backup</dt>
            <dd data-testid="backup-last">
              {!last
                ? 'None yet'
                : last.status === 'done'
                  ? `Done ${when(last.finished_at ?? last.created_at)}`
                  : last.status === 'failed'
                    ? `Failed ${when(last.finished_at ?? last.created_at)}: ${last.error ?? 'unknown error'}`
                    : last.status === 'cancelled'
                      ? 'Cancelled'
                      : 'Running…'}
            </dd>
            <dt className="text-muted-foreground">Next backup</dt>
            <dd>{s.next_run ? when(s.next_run) : 'Nightly backups are off'}</dd>
            {s.free_bytes != null && (
              <>
                <dt className="text-muted-foreground">Free space</dt>
                <dd>{formatBytes(s.free_bytes)}</dd>
              </>
            )}
          </dl>
          <BackupForm initial={s.settings} />
          <div>
            <Button
              variant="outline"
              disabled={now.isPending || last?.status === 'queued' || last?.status === 'running'}
              onClick={() => now.mutate()}
            >
              Back up now
            </Button>
          </div>
          {s.files.length > 0 && (
            <Fold title="Backup files" count={s.files.length}>
              <ul aria-label="Backup files" className="flex max-w-xl flex-col gap-1">
                {s.files.slice(0, 10).map((f) => (
                  <li key={f.name} className="flex gap-3 font-mono text-[12px]">
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="text-muted-foreground">{formatBytes(f.size)}</span>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </>
      )}
    </Section>
  )
}

function BackupForm({ initial }: { initial: BackupSettings }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState(initial)
  const save = useMutation({
    mutationFn: (body: BackupSettings) => call(api().PUT('/api/backups/settings', { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['backups'] })
      toast.success('Saved')
    },
    onError: (e) => toast.error(e.message),
  })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate(draft)
  }
  return (
    <form onSubmit={onSubmit} aria-label="Backup settings" className="flex max-w-xl flex-col gap-4">
      <label className="flex items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          className="size-4 accent-[var(--krill-accent)]"
        />
        <span className="font-medium">Back up every night</span>
      </label>
      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="backup-hour">Time</Label>
          <Select
            id="backup-hour"
            value={draft.hour}
            onChange={(e) => setDraft({ ...draft, hour: Number(e.target.value) })}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')}:00
              </option>
            ))}
          </Select>
        </div>
        <div className="flex w-40 flex-col gap-1.5">
          <Label htmlFor="backup-retention">Keep for (days)</Label>
          <Input
            id="backup-retention"
            type="number"
            min={1}
            max={3650}
            value={draft.retention_days}
            onChange={(e) => setDraft({ ...draft, retention_days: Number(e.target.value) })}
          />
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        The time is the server’s (TZ in .env). Older backups are removed, but the newest database copy is
        always kept.
      </p>
      <div>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  )
}
