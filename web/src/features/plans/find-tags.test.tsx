import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { FindTagsDialog } from './find-tags-dialog'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const job = (id: number, extra: object) => ({ id, type: 'x', status: 'done', ...extra })
const LINK = 'https://someband.bandcamp.com/album/questions'

describe('Find tags from a Bandcamp link', () => {
  it('asks for the page from the browser when Bandcamp refuses Krill, then reads it', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const posted: unknown[] = []
    let approved = false
    fetchMock.mockImplementation(async (input) => {
      const req = input as Request
      const path = new URL(req.url).pathname
      if (path === '/api/albums/1/tag-search') return json(job(1, { status: 'queued' }), 202)
      if (path === '/api/jobs/1') return json(job(1, { result: { candidates: [], errors: {} } }))
      if (path === '/api/albums/1/bandcamp') {
        posted.push(await req.json())
        return json(job(posted.length + 1, { status: 'queued' }), 202)
      }
      if (path === '/api/jobs/2')
        return json(job(2, { status: 'failed', error: 'Bandcamp … answers with a browser check …' }))
      if (path === '/api/jobs/3') return json(job(3, { result: { plan_id: 7 } }))
      if (path === '/api/plans/7/approve') {
        approved = true
        return json(job(4, { status: 'queued' }), 202)
      }
      if (path === '/api/jobs/4') return json(job(4, { result: {} }))
      if (path === '/api/plans/7') return json({ id: 7, status: 'applied', result: { applied: 3 } })
      return json({ detail: 'Not found' }, 404)
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FindTagsDialog
          albumId={1}
          artist="BC Band"
          title="Questions"
          trackCount={3}
          open
          onOpenChange={() => {}}
        />
      </QueryClientProvider>,
    )
    await userEvent.type(screen.getByLabelText('Or tag from a Bandcamp link'), LINK)
    await userEvent.click(screen.getByRole('button', { name: 'Use link' }))
    const source = await screen.findByLabelText('Album page source')
    expect(posted[0]).toMatchObject({ url: LINK, page: null })

    await userEvent.click(source)
    await userEvent.paste('<html>the album page</html>')
    await userEvent.click(screen.getByRole('button', { name: 'Read page' }))
    // Picking the release applies its plan straight away (decision 129).
    await waitFor(() => expect(approved).toBe(true))
    expect(posted[1]).toMatchObject({ url: LINK, page: '<html>the album page</html>' })
  })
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
    if (path === '/api/jobs/1') return json(job(1, { result: { candidates: [], errors: {} } }))
    if (path === '/api/albums/1/bandcamp') return json(job(3, { status: 'queued' }), 202)
    if (path === '/api/jobs/3')
      return json(job(3, ready ? { result: { plan_id: 7 } } : { status: 'running' }))
    return json({ id: 7, status: 'rejected', result: {}, options: {} })
  })
  const client = new QueryClient()
  const dialog = (open: boolean) => (
    <QueryClientProvider client={client}>
      <FindTagsDialog albumId={1} artist="A" title="B" trackCount={3} open={open} onOpenChange={() => {}} />
    </QueryClientProvider>
  )
  const { rerender } = render(dialog(true))
  await userEvent.type(screen.getByLabelText('Or tag from a Bandcamp link'), LINK)
  await userEvent.click(screen.getByRole('button', { name: 'Use link' }))
  await waitFor(() => expect(paths).toContain('GET /api/jobs/3'))
  rerender(dialog(false))
  ready = true
  await waitFor(() => expect(paths).toContain('POST /api/plans/7/reject'), { timeout: 3000 })
  expect(paths).not.toContain('POST /api/plans/7/approve')
})
