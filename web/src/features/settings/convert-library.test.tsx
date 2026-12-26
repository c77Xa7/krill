import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { ConvertLibraryButton } from './convert-library-dialog'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const PLAN = {
  id: 7,
  source: 'convert',
  title: 'Convert library: Convert 5 files to MP3 320 kbps (left out: 3 already MP3)',
  status: 'draft',
  options: { left_out: 3 },
  job_id: null,
  result: {},
  created_at: '2026-12-10T12:00:00Z',
  counts: { total: 5, included: 5, tracks: 5, by_kind: { convert: 5 }, by_status: {} },
}

afterEach(() => fetchMock.mockReset())

it('counts the files first, never converting up by default, then approves the plan', async () => {
  const bodies: Record<string, unknown>[] = []
  const paths: string[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    paths.push(`${req.method} ${path}`)
    if (path === '/api/convert/formats')
      return json([{ format: 'mp3', label: 'MP3', qualities: ['320', '128'], lossless: false }])
    if (path === '/api/plans/convert-library') {
      bodies.push((await req.json()) as Record<string, unknown>)
      return json([PLAN], 201)
    }
    if (path === '/api/plans/7/approve') return json({ id: 9, status: 'queued' }, 202)
    if (path === '/api/jobs/9') return json({ id: 9, status: 'done', progress: null, result: {} })
    if (path === '/api/plans/7') return json({ ...PLAN, status: 'applied', result: { applied: 5 } })
    return json({ detail: 'Not found' }, 404)
  })
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConvertLibraryButton />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Convert library…' }))
  expect(screen.getByRole('checkbox', { name: /Never convert up in bitrate/ })).toBeChecked()
  await user.click(await screen.findByRole('button', { name: 'Count files' }))
  expect(await screen.findByRole('status')).toHaveTextContent('5 files will be converted, 3 files left out.')
  expect(bodies[0]).toEqual({ format: 'mp3', quality: '320', never_up: true, delete_originals: false })

  await user.click(screen.getByRole('button', { name: 'Convert 5 files' }))
  await waitFor(() => expect(paths).toContain('POST /api/plans/7/approve'))
  expect(paths).not.toContain('POST /api/plans/7/reject')
})

it('throws away a count whose options changed while it ran', async () => {
  const paths: string[] = []
  let answer: (r: Response) => void = () => undefined
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    paths.push(`${req.method} ${path}`)
    if (path === '/api/convert/formats')
      return json([{ format: 'mp3', label: 'MP3', qualities: ['320', '128'], lossless: false }])
    if (path === '/api/plans/convert-library') return new Promise<Response>((r) => (answer = r))
    return json(PLAN)
  })
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConvertLibraryButton />
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Convert library…' }))
  const originals = screen.getByRole('checkbox', { name: /Delete the originals/ })
  await user.click(originals)
  await user.click(await screen.findByRole('button', { name: 'Count files' }))
  await waitFor(() => expect(paths).toContain('POST /api/plans/convert-library'))
  await user.click(originals) // keep them after all
  answer(json([PLAN], 201))
  await waitFor(() => expect(paths).toContain('POST /api/plans/7/reject'))
  expect(screen.queryByRole('button', { name: /^Convert 5 files/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Count files' })).toBeInTheDocument()
})
