import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { RemoveTagsSection } from './remove-tags-section'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const tag = (name: string, tracks: number, used = false) => ({ name, tracks, used, example: 'x' })

it('removes the ticked tags from every file, one plan after another', async () => {
  const posted: [string, unknown][] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    if (req.method === 'POST') posted.push([path, await req.json().catch(() => null)])
    if (path === '/api/library/settings') return json({ read_only: false })
    if (path === '/api/library/tags')
      return json([tag('title', 9, true), tag('tlen', 5), tag('', 2), tag('discogs_votes', 1)])
    if (path === '/api/plans/remove-tags/count') return json({ tracks: 6 })
    if (path === '/api/plans/remove-tags') return json([{ id: 7 }, { id: 8 }], 201)
    if (path.endsWith('/approve')) return json({ id: 9, status: 'queued' }, 202)
    if (path === '/api/jobs/9') return json({ id: 9, status: 'done', progress: null, result: {} })
    if (path.startsWith('/api/plans/'))
      return json({ status: 'applied', options: {}, result: { applied: 3 } })
    return json({ detail: 'Not found' }, 404)
  })
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RemoveTagsSection />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Remove tags…' }))
  const dialog = await screen.findByRole('dialog', { name: 'Remove Tags' })
  const button = within(dialog).getByRole('button', { name: 'Remove' })
  // Select all leaves the tags in use alone, and only takes what the search shows.
  await user.click(await within(dialog).findByRole('button', { name: 'Select all 3' }))
  expect(within(dialog).getByRole('checkbox', { name: /^Title/ })).not.toBeChecked()
  expect(within(dialog).getByRole('checkbox', { name: /^\(no name\)/ })).toBeChecked()
  await user.type(within(dialog).getByRole('searchbox'), 'disc')
  await user.click(within(dialog).getByRole('checkbox', { name: /^discogs_votes/ }))
  expect(await within(dialog).findByText('2 tags from 6 files')).toBeInTheDocument()
  await user.click(button)
  await waitFor(() => expect(posted.map(([p]) => p)).toContain('/api/plans/8/approve'), { timeout: 10_000 })
  expect(posted).toContainEqual(['/api/plans/remove-tags', { tags: ['tlen', ''] }])
  expect(posted.findIndex(([p]) => p === '/api/plans/7/approve')).toBeLessThan(
    posted.findIndex(([p]) => p === '/api/plans/8/approve'),
  )
}, 15_000)
