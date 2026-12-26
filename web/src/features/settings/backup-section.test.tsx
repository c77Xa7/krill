import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { BackupSection } from './backup-section'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const JOB = {
  id: 7,
  type: 'backup',
  status: 'failed',
  progress: null,
  result: null,
  error: 'pg_dump failed: connection refused',
  cancel_requested: false,
  created_at: '2026-12-05T03:00:00Z',
  started_at: '2026-12-05T03:00:01Z',
  finished_at: '2026-12-05T03:00:02Z',
}

function setup(folderOk: boolean) {
  const seen: Request[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    seen.push(req)
    if (req.method === 'POST') return json({ ...JOB, id: 8, status: 'queued', error: null }, 202)
    return json({
      settings: { enabled: true, hour: 3, retention_days: 14 },
      folder_ok: folderOk,
      free_bytes: folderOk ? 5 * 1024 ** 3 : null,
      next_run: '2026-12-06T03:00:00Z',
      last_job: JOB,
      files: [
        {
          name: 'krill-20261204-030000.dump',
          kind: 'database',
          size: 2048,
          created_at: '2026-12-04T03:00:00Z',
        },
      ],
    })
  })
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BackupSection />
    </QueryClientProvider>,
  )
  return seen
}

afterEach(() => fetchMock.mockReset())

describe('BackupSection', () => {
  it('shows a failed backup with its error, the files, and starts one on request', async () => {
    const seen = setup(true)
    expect(await screen.findByTestId('backup-last')).toHaveTextContent('pg_dump failed: connection refused')
    expect(screen.getByText('krill-20261204-030000.dump')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back up now' }))
    expect(seen.some((r) => r.method === 'POST' && r.url.endsWith('/api/backups'))).toBe(true)
  })

  it('warns when no backup folder is mounted', async () => {
    setup(false)
    expect(await screen.findByRole('alert')).toHaveTextContent('No backup folder is mounted')
  })
})
