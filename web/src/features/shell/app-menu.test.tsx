import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { serverUrlStore, tokenStore } from '@/lib/connection'

import { AppMenu } from './app-menu'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

it('rescans the library from the menu and says what it found', async () => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const started: unknown[] = []
  const run = { kind: 'incremental', status: 'done', changed: 0, removed: 1, message: null }
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const req = input as Request
    const { pathname } = new URL(req.url)
    if (pathname === '/api/library/scan') {
      started.push(await req.json())
      return json({ id: 5, type: 'scan', status: 'queued' }, 202)
    }
    if (pathname === '/api/jobs/5')
      return json({
        id: 5,
        type: 'scan',
        status: 'done',
        result: { runs: [{ scan_run_id: 8 }, { scan_run_id: 9 }] },
      })
    if (pathname === '/api/library/scan-runs')
      return json([
        { ...run, id: 9, added: 2 },
        { ...run, id: 8, added: 1 },
        { ...run, id: 7, added: 50 }, // an earlier scan's
      ])
    return json({ detail: 'Not found' }, 404)
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <AppMenu />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Menu' }))
  await user.click(await screen.findByRole('button', { name: 'Rescan' }))
  expect(await screen.findByText('Library scanned: 3 added, 2 missing')).toBeInTheDocument()
  expect(started).toEqual([{ full: false }])
})
