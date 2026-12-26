import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { FolderCleanupSection } from './folder-cleanup-section'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => fetchMock.mockReset())

it('lists the folders in a dry run, then removes them only on the Remove button', async () => {
  const runs: unknown[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    if (path === '/api/library/settings') return json({ read_only: false })
    if (path === '/api/folders/cleanup') {
      const body = (await req.json()) as { dry_run: boolean }
      runs.push(body.dry_run)
      return json({ id: body.dry_run ? 1 : 2, status: 'queued' }, 202)
    }
    if (path === '/api/jobs/1')
      return json({
        id: 1,
        status: 'done',
        result: { total: 1, files: 2, permanent: false, folders: [{ root: 'Music', path: 'Old', files: 2 }] },
      })
    if (path === '/api/jobs/2') return json({ id: 2, status: 'done', result: { removed: 1, failed: [] } })
    return json({ detail: 'Not found' }, 404)
  })
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <FolderCleanupSection />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Find folders to remove…' }))
  expect(await screen.findByText('Music/Old')).toBeInTheDocument()
  expect(runs).toEqual([true])
  await user.click(await screen.findByRole('button', { name: 'Remove 1 folder' }))
  await waitFor(() => expect(runs).toEqual([true, false]))
})
