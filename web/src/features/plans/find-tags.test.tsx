import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'
import { toast } from '@/lib/toast'

import { FindTagsDialog } from './find-tags-dialog'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const job = (id: number, extra: object) => ({ id, type: 'x', status: 'done', ...extra })
const RELEASE = {
  source: 'musicbrainz',
  id: 'rel-1',
  url: 'https://musicbrainz.org/release/rel-1',
  title: 'Questions',
  artist: 'MB Band',
  track_count: 3,
}
const found = { result: { candidates: [RELEASE], errors: {} } }

const dialog = (client: QueryClient, open = true) => (
  <QueryClientProvider client={client}>
    <FindTagsDialog albumId={1} artist="A" title="B" trackCount={3} open={open} onOpenChange={() => {}} />
  </QueryClientProvider>
)

it('applies the picked release straight away, asking for its cover too', async () => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const posted: unknown[] = []
  let approved = false
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    if (path === '/api/albums/1/tag-search') return json(job(1, { status: 'queued' }), 202)
    if (path === '/api/jobs/1') return json(job(1, found))
    if (path === '/api/albums/1/musicbrainz') {
      posted.push(await req.json())
      return json(job(3, { status: 'queued' }), 202)
    }
    if (path === '/api/jobs/3') return json(job(3, { result: { plan_id: 7, cover_found: false } }))
    if (path === '/api/plans/7/approve') {
      approved = true
      return json(job(4, { status: 'queued' }), 202)
    }
    if (path === '/api/jobs/4') return json(job(4, { result: {} }))
    if (path === '/api/plans/7') return json({ id: 7, status: 'applied', result: { applied: 3 } })
    return json({ detail: 'Not found' }, 404)
  })
  const info = vi.spyOn(toast, 'info')
  render(dialog(new QueryClient()))
  await userEvent.click(await screen.findByRole('button', { name: /^Use Questions/ }))
  // Picking the release applies its plan (decision 129), and a missing cover is said.
  await waitFor(() => expect(approved).toBe(true))
  expect(posted).toEqual([{ include_art: true, release_id: 'rel-1' }])
  expect(info).toHaveBeenCalledWith(expect.stringContaining('No cover was found'))
})

it('applies nothing once the dialog was closed during the lookup', async () => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const paths: string[] = []
  let ready = false
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    paths.push(`${req.method} ${path}`)
    if (path === '/api/albums/1/tag-search') return json(job(1, { status: 'queued' }), 202)
    if (path === '/api/jobs/1') return json(job(1, { result: found.result }))
    if (path === '/api/albums/1/musicbrainz') return json(job(3, { status: 'queued' }), 202)
    if (path === '/api/jobs/3')
      return json(job(3, ready ? { result: { plan_id: 7 } } : { status: 'running' }))
    return json({ id: 7, status: 'rejected', result: {}, options: {} })
  })
  const client = new QueryClient()
  const { rerender } = render(dialog(client))
  await userEvent.click(await screen.findByRole('button', { name: /^Use Questions/ }))
  await waitFor(() => expect(paths).toContain('GET /api/jobs/3'))
  rerender(dialog(client, false))
  ready = true
  await waitFor(() => expect(paths).toContain('POST /api/plans/7/reject'), { timeout: 3000 })
  expect(paths).not.toContain('POST /api/plans/7/approve')
})
