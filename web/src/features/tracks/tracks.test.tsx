import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterAll, beforeAll, vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { cleanGroup, countRules } from './filter-builder'
import { ALBUM_LAYOUT, parseLayout, DEFAULT_LAYOUT } from './columns'
import { TracksPage } from './tracks-page'
import { TracksTable } from './tracks-table'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const row = (id: number) => ({
  id,
  title: `Song ${id}`,
  file_name: `${id}.flac`,
  artist: 'Artist',
  artists: ['Artist'],
  album: 'Album',
  album_id: 1,
  album_artist: 'Artist',
  track_no: id,
  disc_no: 1,
  year: 2020,
  genre: 'Rock',
  duration: 200,
  format: 'flac',
  codec: 'flac',
  bitrate: 900000,
  sample_rate: 44100,
  bit_depth: 16,
  status: 'present',
  has_art: false,
  path: `a/${id}.flac`,
  folder_id: 'tok',
  file_size: 1000,
  added: '2026-12-01T00:00:00Z',
  rating: id % 2 ? 80 : null,
  loved: false,
  play_count: 0,
  last_played: null,
})

function setup() {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const bodies: unknown[] = []
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const req = input as Request
    const url = req.url
    if (url.endsWith('/api/tracks/query')) {
      bodies.push(await req.clone().json())
      return json({ items: [row(1), row(2), row(3)], next_cursor: null, total: 3 })
    }
    if (url.endsWith('/api/me/settings')) return json({})
    return json({})
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/tracks']}>
        <TracksPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return bodies
}

describe('TracksPage', () => {
  it('loads the first page with a total and settles', async () => {
    const bodies = setup()
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Tracks, 3 tracks'),
    )
    expect(bodies[0]).toMatchObject({ with_total: true, limit: 500, filter: null, sort: [] })
    // No request loop once settled.
    const n = fetchMock.mock.calls.length
    await new Promise((r) => setTimeout(r, 300))
    expect(fetchMock.mock.calls.length).toBe(n)
  })
})

describe('Shift selection', () => {
  const size = { clientHeight: 640, offsetHeight: 640, offsetWidth: 900 }
  beforeAll(() => {
    for (const [k, v] of Object.entries(size))
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v })
    HTMLElement.prototype.scrollTo ??= () => undefined
  })
  afterAll(() => {
    for (const k of Object.keys(size)) Reflect.deleteProperty(HTMLElement.prototype, k)
  })

  it('takes every row of the range, also those never loaded, and starts afresh in a new sort', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const TOTAL = 1200
    fetchMock.mockImplementation(async (input) => {
      const req = input as Request
      if (!req.url.endsWith('/api/tracks/query')) return json({})
      const { offset = 0 } = (await req.clone().json()) as { offset?: number }
      const n = Math.max(0, Math.min(500, TOTAL - offset))
      return json({ items: Array.from({ length: n }, (_, i) => row(offset + i + 1)), total: TOTAL })
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onSelected = vi.fn<(s: Set<number>) => void>()
    const table = (query: object) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TracksTable
            query={query}
            layout={DEFAULT_LAYOUT}
            selected={new Set()}
            onSelectedChange={onSelected}
            label="Tracks"
          />
        </MemoryRouter>
      </QueryClientProvider>
    )
    // The last page was in view before; the middle one never was.
    client.setQueryData(['track-query', {}, 2], {
      items: Array.from({ length: 200 }, (_, i) => row(1001 + i)),
    })
    const { rerender } = render(table({}))
    const first = (await screen.findAllByText('Song 1'))[0]
    fireEvent.keyDown(first, { key: ' ' }) // the range starts at row 1
    expect(onSelected).toHaveBeenLastCalledWith(new Set([1]))
    fireEvent.keyDown(first, { key: 'End' })
    fireEvent.keyDown(first, { key: ' ', shiftKey: true })
    await waitFor(() => expect(onSelected.mock.lastCall?.[0].size).toBe(TOTAL))

    // Sorted anew, that row is somewhere else: Shift picks one row, not a range from the old place.
    rerender(table({ sort: [{ field: 'title', desc: true }] }))
    const again = (await screen.findAllByText('Song 2'))[0]
    fireEvent.keyDown(again, { key: 'Home' })
    fireEvent.keyDown(again, { key: 'ArrowDown' })
    fireEvent.keyDown(again, { key: ' ', shiftKey: true })
    await waitFor(() => expect(onSelected).toHaveBeenLastCalledWith(new Set([2])))
  })
})

describe('filters and layouts', () => {
  it('drops incomplete rules', () => {
    const g = cleanGroup({
      op: 'and',
      rules: [
        { field: 'artist', op: 'contains', value: '' },
        { field: 'year', op: 'between', values: [1990, ''] },
        { field: 'genre', op: 'empty' },
        { op: 'or', rules: [{ field: 'tag:', op: 'eq', value: 'x' }] },
      ],
    })
    expect(g).toEqual({ op: 'and', rules: [{ field: 'genre', op: 'empty' }] })
    expect(countRules(g)).toBe(1)
  })

  it('repairs stored column layouts', () => {
    expect(parseLayout(null)).toBe(DEFAULT_LAYOUT)
    const l = parseLayout({
      order: ['title', 'nope'],
      hidden: ['nope'],
      widths: { title: 300, x: 5, artist: 10 },
    })
    expect(l.order[0]).toBe('title')
    expect(l.order).not.toContain('nope')
    expect(l.order).toHaveLength(DEFAULT_LAYOUT.order.length)
    expect(l.widths).toEqual({ title: 300 })
  })

  it('uses the album defaults for album tracklists', () => {
    const shown = (l: typeof ALBUM_LAYOUT) => l.order.filter((id) => !l.hidden.includes(id))
    expect(parseLayout(undefined, ALBUM_LAYOUT)).toBe(ALBUM_LAYOUT)
    expect(shown(ALBUM_LAYOUT)).toEqual(['track_no', 'title', 'artist', 'duration'])
    // A stored layout missing some columns gets them back hidden by the album defaults.
    const l = parseLayout({ order: ['title', 'track_no'], hidden: [] }, ALBUM_LAYOUT)
    expect(l.order.slice(0, 2)).toEqual(['title', 'track_no'])
    expect(l.hidden).toContain('album')
    expect(l.hidden).not.toContain('artist')
    expect(shown(l)).toEqual(['title', 'track_no', 'artist', 'duration'])
  })
})
