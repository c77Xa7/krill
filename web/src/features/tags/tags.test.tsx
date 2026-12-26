import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { diffTags, TagForm, TrackPage } from './track-page'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const TRACK = {
  id: 7,
  title: 'Overture',
  file_name: '01 Overture.flac',
  artist: 'Orchestra',
  artists: ['Orchestra'],
  album: 'Tones',
  album_id: 3,
  album_artist: 'Orchestra',
  track_no: 1,
  disc_no: 1,
  year: 2020,
  genre: 'Classical',
  duration: 61,
  format: 'flac',
  codec: 'flac',
  bitrate: 900000,
  sample_rate: 44100,
  bit_depth: 16,
  status: 'present',
  has_art: false,
  library_root_id: 1,
  relative_path: 'Orchestra/Tones/01 Overture.flac',
  file_size: 1000,
  channels: 2,
  track_total: 5,
  disc_total: 1,
  date: '2020',
  genres: ['Classical'],
  compilation: false,
  has_lyrics: false,
  audio_hash: null,
  tags: { title: ['Overture'], artist: ['Orchestra'], genre: ['Classical'], mood: ['calm'], rating: ['80'] },
  personal: { rating: 80, loved: false, play_count: 0, skip_count: 0, last_played: null },
}
const CHANGE = {
  id: 11,
  track_id: 7,
  track_title: 'Overture',
  track_file: '01 Overture.flac',
  job_id: 20,
  source: 'user',
  created_at: '2026-12-04T12:00:00Z',
  undone_by_id: null,
  file_written: true,
  changes: [{ field: 'title', old_value: ['Old'], new_value: ['Overture'] }],
}
const done = (id: number) => json({ id, type: 'x', status: 'done', result: {}, error: null })

function routes(readOnly = false) {
  const seen: Request[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    seen.push(req)
    const path = new URL(req.url).pathname
    if (path === '/api/tracks/7') return json(TRACK)
    if (path === '/api/tracks/7/history') return json([CHANGE])
    if (path === '/api/library/settings') return json({ read_only: readOnly })
    if (path === '/api/tracks/7/tags') return json({ id: 21, status: 'queued' }, 202)
    if (path === '/api/change-sets/11/undo') return json({ id: 22, status: 'queued' }, 202)
    if (path.startsWith('/api/jobs/')) return done(Number(path.split('/')[3]))
    return json({ detail: 'Not found' }, 404)
  })
  return seen
}

function renderTrack() {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/tracks/7']}>
        <Routes>
          <Route path="/tracks/:trackId" element={<TrackPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => fetchMock.mockReset())

describe('diffTags', () => {
  it('sends only changed fields, splits on ; and removes emptied fields', () => {
    expect(
      diffTags({ title: 'A', artist: 'X; Y', genre: 'Rock' }, { title: 'A', artist: 'X;Y; Z', genre: ' ' }),
    ).toEqual({ artist: ['X', 'Y', 'Z'], genre: null })
  })
})

describe('TagForm', () => {
  it('saves a new field that was typed but not added, and stays open when the server refuses', async () => {
    const seen = routes()
    const answer = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async (input, init) => {
      const req = input as Request
      if (!req.url.endsWith('/api/tracks/7/tags')) return (answer as typeof fetch)(input, init)
      seen.push(req)
      return json({ detail: 'Krill is in read-only mode' }, 409)
    })
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const onSaved = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TagForm track={TRACK as never} readOnly={false} onSaved={onSaved} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await userEvent.type(screen.getByLabelText('New field name'), 'Catalogue No')
    await userEvent.type(screen.getByLabelText('New field value'), 'K 551')
    await userEvent.click(screen.getByRole('button', { name: 'Save to file' }))
    await waitFor(() => expect(seen.some((r) => r.method === 'POST')).toBe(true))
    expect(
      await seen
        .find((r) => r.method === 'POST')
        ?.clone()
        .json(),
    ).toEqual({
      changes: { catalogue_no: ['K 551'] },
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save to file' })).toBeEnabled())
    expect(onSaved).not.toHaveBeenCalled()
  })
})

describe('TrackPage', () => {
  it('saves only the changed tags and shows the history with undo', async () => {
    const seen = routes()
    renderTrack()
    const title = await screen.findByRole('combobox', { name: 'Title' })
    expect(screen.queryByRole('combobox', { name: 'rating' })).toBeNull() // ratings are not tags
    await userEvent.clear(title)
    await userEvent.type(title, 'Prelude')
    await userEvent.click(screen.getByRole('button', { name: 'Save to file' }))

    await waitFor(() => expect(seen.some((r) => r.url.endsWith('/api/jobs/21'))).toBe(true))
    const post = seen.find((r) => r.method === 'POST' && r.url.endsWith('/tags'))
    expect(await post?.clone().json()).toEqual({ changes: { title: ['Prelude'] } })

    expect(await screen.findByText('Old')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Undo this change/ }))
    await waitFor(() => expect(seen.some((r) => r.url.endsWith('/api/change-sets/11/undo'))).toBe(true))
  })

  it('explains read-only mode and blocks saving', async () => {
    routes(true)
    renderTrack()
    const title = await screen.findByRole('combobox', { name: 'Title' })
    await userEvent.type(title, '!')
    expect(await screen.findByRole('note')).toHaveTextContent('Read-only mode is on')
    expect(screen.getByRole('button', { name: 'Save to file' })).toBeDisabled()
  })
})
