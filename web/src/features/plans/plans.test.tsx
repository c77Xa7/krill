import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterAll, beforeAll, vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import type { PlanItem } from './api'
import { affectsPath, changedFields, cleanOp, emptyOp, PlanDialogs } from './plan-dialogs'
import { planDialog } from './store'
import { ApplyProgress, duration, invalidateLibrary, secondsLeft, waitingText } from './apply-toast'
import { describeChange, PlanReviewDialog } from './plan-review-dialog'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const TOTAL = 5000
const item = (id: number, include = true): PlanItem => ({
  id,
  track_id: id,
  kind: 'tags',
  include,
  changes: { genre: { old: ['Rock'], new: ['Pop'] } },
  image_id: null,
  sidecars: [],
  note: null,
  status: 'pending',
  error: null,
  title: `Song ${id}`,
  artist: 'Artist',
  album: 'Album',
  path: `a/${id}.flac`,
})

const plan = (status = 'draft') => ({
  id: 9,
  source: 'batch',
  title: 'Batch edit: set genre (5,000 tracks)',
  status,
  options: {},
  job_id: status === 'draft' ? null : 3,
  result: status === 'applied' ? { applied: TOTAL - 1, stale: 0, failed: 0, skipped: 1 } : {},
  created_at: '2026-12-05T10:00:00Z',
  counts: { total: TOTAL, included: TOTAL, tracks: TOTAL, by_kind: { tags: TOTAL }, by_status: {} },
})

describe('describeChange and cleanOp', () => {
  it('describes each kind', () => {
    expect(describeChange(item(1))).toEqual([{ field: 'genre', old: 'Rock', new: 'Pop' }])
    const move = { ...item(2), kind: 'move', changes: { path: { old: ['a/b.mp3'], new: ['c/d.mp3'] } } }
    expect(describeChange(move)).toEqual([{ field: 'path', old: 'a/b.mp3', new: 'c/d.mp3' }])
    const art = { ...item(3), kind: 'art', changes: { art: { old: null, new: ['sha256:x'] } } }
    expect(describeChange(art)[0]).toMatchObject({ old: 'no cover', new: 'new cover' })
    const conv = { ...item(4), kind: 'convert', changes: { convert: { old: ['a.flac'], new: ['a.mp3'] } } }
    expect(describeChange(conv)).toEqual([{ field: 'convert', old: 'a.flac', new: 'a.mp3' }])
    const del = { ...item(5), kind: 'trash', changes: { trash: { old: ['a.flac'], new: null } } }
    expect(describeChange(del)).toEqual([{ field: 'delete', old: 'a.flac', new: 'Krill’s trash folder' }])
    expect(describeChange(del, true)[0].new).toBe('deleted for good')
  })
  it('splits set values on semicolons', () => {
    expect(cleanOp({ op: 'set', field: 'genre', values: ['Rock; Pop ;'] })).toEqual({
      op: 'set',
      field: 'genre',
      values: ['Rock', 'Pop'],
    })
  })
})

describe('ApplyProgress', () => {
  it('shows a bar, done and left, the percentage and the time left', () => {
    render(<ApplyProgress progress={{ done: 3, total: 12 }} eta={{ seconds: 90, at: Date.now() + 90_000 }} />)
    expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveAttribute('aria-valuenow', '25')
    expect(screen.getByText(/^3 done, 9 left · 25% · about 2 min left \(\d\d:\d\d/)).toBeInTheDocument()
  })
  it('says what a job with no progress waits for', () => {
    render(<ApplyProgress progress={null} />)
    expect(screen.getByText('Starting…')).toBeInTheDocument()
    expect(waitingText({ status: 'queued', waiting_for: 'change' }, 0)).toMatch(/another change/)
    expect(waitingText({ status: 'queued', waiting_for: 'scan' }, 0)).toMatch(/library scan/)
    expect(waitingText({ status: 'queued', waiting_for: null }, 0)).toBe('Starting…')
    expect(waitingText({ status: 'running' }, 5000)).toMatch(/music drive/)
  })
  it('estimates the time left from the pace so far', () => {
    // 4 items in 8 seconds since first seen: 2 s each, 10 left.
    expect(secondsLeft({ at: 0, done: 2 }, 8000, { done: 6, total: 16 })).toBe(20)
    expect(secondsLeft({ at: 0, done: 6 }, 8000, { done: 6, total: 16 })).toBeNull()
    expect([duration(40), duration(180), duration(3900)]).toEqual(['40 s', '3 min', '1 h 5 min'])
  })
})

describe('invalidateLibrary', () => {
  it('refreshes tags, covers and albums after a plan, nothing else', async () => {
    const qc = new QueryClient()
    for (const key of [['art', 'album', 1, 512], ['album', 1], ['albums', {}], ['plans'], ['settings']])
      qc.setQueryData(key, 1)
    await invalidateLibrary(qc)
    const stale = qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.isInvalidated)
      .map((q) => q.queryKey[0])
    expect(stale.sort()).toEqual(['album', 'albums', 'art'])
  })
})

describe('PlanReviewDialog', () => {
  // jsdom lays nothing out: give the list a viewport so the virtualiser renders rows.
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 900 })
  })
  afterAll(() => {
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
  })

  it('stays responsive with 5,000 items, partially approves and applies in the background', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const calls: { method: string; path: string; body?: unknown }[] = []
    let status = 'draft'
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const req = input as Request
      const url = new URL(req.url)
      const body =
        req.method === 'GET'
          ? undefined
          : await req
              .clone()
              .text()
              .then((t) => (t ? JSON.parse(t) : undefined))
      calls.push({ method: req.method, path: url.pathname, body })
      if (url.pathname === '/api/plans/9/items') {
        const offset = Number(url.searchParams.get('offset'))
        const limit = Number(url.searchParams.get('limit'))
        const n = Math.max(0, Math.min(limit, TOTAL - offset))
        return json({ items: Array.from({ length: n }, (_, i) => item(offset + i + 1)), total: TOTAL })
      }
      if (url.pathname === '/api/plans/9/items/1' && req.method === 'PATCH') return json(item(1, false))
      if (url.pathname === '/api/plans/9/approve') {
        status = 'applied'
        return json({ id: 3, type: 'apply_plan', status: 'queued' }, 202)
      }
      if (url.pathname === '/api/jobs/3') return json({ id: 3, type: 'apply_plan', status: 'done' })
      if (url.pathname === '/api/plans/9') return json(plan(status))
      return json({})
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <PlanReviewDialog planId={9} onClose={onClose} />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(screen.getByText('5,000 of 5,000 items included')).toBeInTheDocument())
    // Ten pages of 500 load; only rows in view are in the DOM.
    expect(calls.filter((c) => c.path === '/api/plans/9/items')).toHaveLength(10)
    const rendered = screen.getAllByRole('listitem').length
    expect(rendered).toBeGreaterThan(0)
    expect(rendered).toBeLessThan(100)

    const user = userEvent.setup()
    await user.click(screen.getByRole('checkbox', { name: 'Include Song 1' }))
    await waitFor(() => expect(screen.getByText('4,999 of 5,000 items included')).toBeInTheDocument())
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ include: false, new: null })

    await user.click(screen.getByRole('button', { name: 'Approve 4,999 changes' }))
    // The dialog closes; the toast shows the job, then reads the applied plan.
    expect(onClose).toHaveBeenCalled()
    await waitFor(() => expect(calls.some((c) => c.path === '/api/jobs/3')).toBe(true))
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/plans/9/approve')).toBe(true)
    await waitFor(() => expect(calls.filter((c) => c.path === '/api/plans/9').length).toBeGreaterThan(1))
  })
})

describe('album editor', () => {
  it('shows shared values, marks mixed ones and plans only the changed fields', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    let posted: unknown = null
    fetchMock.mockImplementation(async (input) => {
      const req = input as Request
      const path = new URL(req.url).pathname
      if (path === '/api/albums/1/tags')
        return json([
          { track_id: 11, tags: { artist: ['Alpha'], genre: ['Rock'], album: ['Mix'] } },
          { track_id: 12, tags: { artist: ['Beta'], genre: ['Rock'], album: ['Mix'], compilation: ['1'] } },
        ])
      if (path === '/api/plans/batch') {
        posted = await req.json()
        return json(plan(), 201)
      }
      if (path === '/api/library/settings')
        return json({ organiser_pattern: '{albumartist|artist}/{year} - {album}/{track:02} {title}' })
      return json({ detail: 'Not found' }, 404)
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PlanDialogs />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => planDialog.open({ kind: 'album', albumIds: [1], label: '“Mix”' }))

    const genre = await screen.findByLabelText('Genre')
    expect(genre).toHaveValue('Rock')
    const artist = screen.getByLabelText('Artist')
    expect(artist).toHaveValue('')
    expect(artist).toHaveAttribute('placeholder', 'Mixed')
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled()

    // Reorganising the folder path is off until a field the organiser pattern uses changes; the
    // user can still turn it off.
    const reorganise = screen.getByRole('checkbox', { name: /Reorganise the folder path/ })
    await userEvent.clear(genre)
    expect(reorganise).not.toBeChecked()
    await userEvent.type(artist, 'Various Artists')
    // Marked on one track only: No takes it off that one.
    const compilation = screen.getByRole('combobox', { name: 'Compilation' })
    expect(compilation).toHaveDisplayValue('Mixed')
    await userEvent.selectOptions(compilation, 'No')
    await waitFor(() => expect(reorganise).toBeChecked())
    await userEvent.click(reorganise)
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(posted).not.toBeNull())
    expect(posted).toEqual({
      target: { track_ids: [11, 12], album_ids: null, query: null },
      ops: [
        { op: 'set', field: 'artist', values: ['Various Artists'] },
        { op: 'clear', field: 'genre' },
        { op: 'clear', field: 'compilation' },
      ],
      organise: false,
    })
    act(() => planDialog.close())
  })
})

describe('reorganise the folder path', () => {
  it('knows which edits change a file’s path', () => {
    const pattern = '{albumartist|artist}/{year} - {album}/[{disc}-]{track:02} {title}'
    expect(affectsPath(pattern, ['genre', 'comment'])).toBe(false)
    for (const f of ['artist', 'albumartist', 'date', 'discnumber', 'tracknumber'])
      expect(affectsPath(pattern, [f])).toBe(true)
    expect(affectsPath('{artist}/{title}', ['date', 'album'])).toBe(false)
    expect(changedFields({ op: 'set', field: 'album', values: [' '] })).toEqual([])
    expect(changedFields(emptyOp('split'))).toEqual(['title', 'artist'])
  })
})

describe('batch edit', () => {
  it('offers every field in a list: the usual ones and those the library has', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    fetchMock.mockImplementation(async (input) => {
      const path = new URL((input as Request).url).pathname
      if (path === '/api/tidy/fields') return json([{ name: 'mood', tracks: 4 }])
      return json({ detail: 'Not found' }, 404)
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PlanDialogs />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => planDialog.open({ kind: 'batch', target: { track_ids: [1] }, label: '1 track' }))
    const field = await screen.findByRole('combobox', { name: 'Field for operation 1' })
    expect(field).toHaveValue('genre')
    await screen.findByRole('option', { name: 'Mood' })
    const names = screen.getAllByRole('option').map((o) => o.textContent)
    for (const n of ['Title', 'Artist', 'Album artist', 'Genre', 'Label', 'Track number', 'Mood'])
      expect(names).toContain(n)
    // Compilation is not a field to tidy, so the server's list leaves it out: it is always offered.
    await userEvent.selectOptions(field, 'compilation')
    expect(field).toHaveDisplayValue('Compilation')
    expect(screen.getByPlaceholderText('1 for yes, 0 for no')).toBeVisible()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Operation 1' }), 'clear')
    expect(screen.getByRole('combobox', { name: 'Field for operation 1' })).toHaveValue('compilation')
    act(() => planDialog.close())
  })
})

describe('convert dialog', () => {
  it('sends the format, quality, destination and delete choice for the selected albums', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    let posted: unknown = null
    fetchMock.mockImplementation(async (input) => {
      const req = input as Request
      const path = new URL(req.url).pathname
      if (path === '/api/convert/formats')
        return json([
          { format: 'mp3', label: 'MP3', qualities: ['320', '256', 'v0'], lossless: false },
          { format: 'flac', label: 'FLAC', qualities: ['8', '5'], lossless: true },
        ])
      if (path === '/api/library/roots') return json([{ id: 4, name: 'Music' }])
      if (path === '/api/library/settings')
        return json({ organiser_pattern: '{albumartist}/{album}/{title}' })
      if (path === '/api/plans/convert') {
        posted = await req.json()
        return json(plan(), 201)
      }
      return json({ detail: 'Not found' }, 404)
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PlanDialogs />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => planDialog.open({ kind: 'convert', target: { album_ids: [7, 8] }, label: '2 selected albums' }))

    const quality = await screen.findByLabelText('Quality')
    await waitFor(() => expect(quality).toHaveValue('320'))
    expect(screen.getByRole('option', { name: 'VBR V0 (variable)' })).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('In another folder'))
    const pattern = await screen.findByLabelText(/^Folders and file names inside it/)
    await waitFor(() => expect(pattern).toHaveValue('{albumartist}/{album}/{title}'))
    await user.clear(pattern)
    await user.type(pattern, 'MP3/{{album}/{{title}')
    await user.click(screen.getByLabelText(/Delete the originals/))
    await user.click(screen.getByRole('button', { name: 'Review conversion' }))
    await waitFor(() => expect(posted).not.toBeNull())
    expect(posted).toEqual({
      target: { track_ids: null, album_ids: [7, 8], query: null },
      format: 'mp3',
      quality: '320',
      destination: 'folder',
      root_id: 4,
      pattern: 'MP3/{album}/{title}',
      delete_originals: true,
    })
    act(() => planDialog.close())
  })
})

/** The dialogs over a server that answers these paths; returns the requests made. */
function dialogs(answer: (path: string, req: Request) => Response | undefined | Promise<Response>) {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const seen: { path: string; body: unknown }[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    const body = req.method === 'GET' ? null : await req.clone().json().catch(() => null) // prettier-ignore
    seen.push({ path: `${req.method} ${path}`, body })
    return (await answer(path, req)) ?? json({ detail: 'Not found' }, 404)
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <PlanDialogs />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return seen
}

describe('dialogs that change files', () => {
  afterEach(() => act(() => planDialog.close()))

  it('does not apply a batch edit with an empty Set, which would clear the field', async () => {
    dialogs(() => undefined)
    act(() => planDialog.open({ kind: 'batch', target: { track_ids: [1] }, label: '1 track' }))
    const apply = await screen.findByRole('button', { name: 'Apply' })
    expect(apply).toBeDisabled()
    expect(screen.getByText(/To empty a field, choose Clear/)).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('New value for operation 1'), 'Rock')
    expect(apply).toBeEnabled()
  })

  it('takes what was typed in Edit Album along to More operations', async () => {
    dialogs((path) =>
      path === '/api/albums/1/tags' ? json([{ track_id: 11, tags: { genre: ['Rock'] } }]) : undefined,
    )
    act(() => planDialog.open({ kind: 'album', albumIds: [1], label: '“Mix”' }))
    const genre = await screen.findByLabelText('Genre')
    await userEvent.clear(genre)
    await userEvent.type(genre, 'Jazz')
    await userEvent.click(screen.getByRole('button', { name: 'More operations…' }))
    expect(await screen.findByLabelText('New value for operation 1')).toHaveValue('Jazz')
  })

  it('does not delete while it is unknown whether undo will work', async () => {
    dialogs((path) =>
      path === '/api/library/settings' ? json({ detail: 'Database is down' }, 503) : undefined,
    )
    act(() => planDialog.open({ kind: 'delete', target: { track_ids: [1] }, label: '1 track' }))
    expect(await screen.findByText(/could not check/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled()
  })

  it('does not delete for good when the dialog promised the trash', async () => {
    let bypass = false
    const seen = dialogs((path) => {
      if (path === '/api/library/settings') return json({ bypass_trash: bypass })
      if (path === '/api/plans/delete') return json({ ...plan(), options: { permanent: bypass } }, 201)
      if (path === '/api/plans/9/reject') return json(plan('rejected'))
      return undefined
    })
    act(() => planDialog.open({ kind: 'delete', target: { track_ids: [1] }, label: '1 track' }))
    const button = await screen.findByRole('button', { name: 'Delete' })
    await waitFor(() => expect(button).toBeEnabled())
    bypass = true // switched on somewhere else
    await userEvent.click(button)
    expect(await screen.findByRole('button', { name: 'Delete for Good' })).toBeInTheDocument()
    const paths = seen.map((r) => r.path)
    expect(paths).toContain('POST /api/plans/9/reject')
    expect(paths).not.toContain('POST /api/plans/9/approve')
  })
})

describe('reviewing a plan', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 900 })
  })
  afterAll(() => {
    for (const k of ['clientHeight', 'offsetHeight', 'offsetWidth'])
      Reflect.deleteProperty(HTMLElement.prototype, k)
  })
  afterEach(() => act(() => planDialog.close()))

  it('waits for an open edit before it can be approved', async () => {
    dialogs((path) => {
      if (path === '/api/plans/9') return json(plan())
      if (path === '/api/plans/9/items') return json({ items: [item(1)], next_cursor: null, total: 1 })
      return undefined
    })
    act(() => planDialog.open({ kind: 'review', planId: 9 }))
    const approve = await screen.findByRole('button', { name: /^Approve/ })
    await waitFor(() => expect(approve).toBeEnabled())
    await userEvent.click(await screen.findByRole('button', { name: /^Edit new values/ }))
    expect(approve).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(approve).toBeEnabled()
  })

  it('offers no undo for files deleted for good', async () => {
    dialogs((path) => {
      if (path === '/api/plans/9') return json({ ...plan('applied'), options: { permanent: true } })
      if (path === '/api/plans/9/items') return json({ items: [], next_cursor: null, total: 0 })
      return undefined
    })
    act(() => planDialog.open({ kind: 'review', planId: 9 }))
    expect(await screen.findByRole('button', { name: 'Done' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
  })
})
