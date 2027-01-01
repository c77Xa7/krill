import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { AddToPlaylistDialog, addToPlaylist } from './add-dialog'
import { moveAlbum, type Entry } from './api'
import { PlaylistPage } from './playlist-page'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const track = (id: number) => ({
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
  genre: null,
  duration: 200,
  format: 'flac',
  codec: 'flac',
  bitrate: null,
  sample_rate: 44100,
  bit_depth: 16,
  status: 'present',
  has_art: false,
  path: `a/${id}.flac`,
  folder_id: 'f',
  rating: null,
  loved: false,
  play_count: 0,
  last_played: null,
})

describe('moveAlbum', () => {
  // The album of each entry; null is a track without one.
  const list = (...albums: (number | null)[]) =>
    albums.map((a, i) => ({ entry_id: i, position: i, track: { ...track(i), album_id: a } }) as Entry)
  const albums = (e: Entry[]) => e.map((x) => x.track.album_id)
  it('moves all of an album’s tracks before another album, or to the end', () => {
    expect(albums(moveAlbum(list(1, 1, 2, 3), 3, 1))).toEqual([3, 1, 1, 2])
    expect(albums(moveAlbum(list(1, 1, 2, 3), 1, 3))).toEqual([2, 1, 1, 3])
    expect(albums(moveAlbum(list(1, 1, 2, 3), 1, null))).toEqual([2, 3, 1, 1])
    // Spread tracks come together, in their own order; loose ones stay where they are.
    const mixed = moveAlbum(list(1, null, 2, 1), 1, 2)
    expect(albums(mixed)).toEqual([null, 1, 1, 2])
    expect(mixed.map((e) => e.entry_id)).toEqual([1, 0, 3, 2])
  })
})

const playlist = (id: number, name: string, updated_at: string) => ({
  id,
  name,
  kind: 'manual',
  query: null,
  limit: null,
  track_count: 2,
  folder_id: null,
  ranked: false,
  has_picture: false,
  cover_album_ids: [],
  created_at: '2026-12-01T10:00:00Z',
  updated_at,
})

describe('AddToPlaylistDialog', () => {
  it('lists the last edited first, searches, and asks before adding a track twice', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    const added: unknown[] = []
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const req = input as Request
      const { pathname } = new URL(req.url)
      if (pathname === '/api/playlists')
        return json([
          playlist(1, 'Ambient', '2026-12-02T10:00:00Z'),
          playlist(2, 'Techno', '2026-12-20T10:00:00Z'),
        ])
      if (pathname.endsWith('/check')) return json({ track_ids: [5] })
      if (pathname === '/api/playlists/2/tracks') {
        added.push(await req.clone().json())
        return json(playlist(2, 'Techno', '2026-12-21T10:00:00Z'))
      }
      return json({})
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AddToPlaylistDialog />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => addToPlaylist.set({ target: { track_ids: [5, 6] }, label: '2 tracks' }))
    const names = () =>
      within(screen.getByRole('list', { name: 'Playlists' }))
        .getAllByRole('button')
        .map((b) => b.textContent)
    await screen.findByRole('list', { name: 'Playlists' })
    expect(names()[0]).toContain('Techno')
    const user = userEvent.setup()
    await user.type(screen.getByRole('searchbox', { name: 'Search playlists' }), 'amb')
    expect(names()).toHaveLength(1)
    await user.clear(screen.getByRole('searchbox', { name: 'Search playlists' }))

    await user.click(screen.getByRole('button', { name: /Techno/ }))
    expect(await screen.findByText(/1 of these 2 tracks is already in Techno/)).toBeInTheDocument()
    expect(added).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Add the other 1' }))
    await waitFor(() => expect(added).toEqual([{ track_ids: [6], at: null }]))
  })
})

describe('PlaylistPage', () => {
  it('reorders and removes entries from the row menu', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    let order = [1, 2, 3]
    const calls: { path: string; body: unknown }[] = []
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const req = input as Request
      const url = new URL(req.url)
      if (req.method === 'POST') {
        const body = await req.clone().json()
        if (url.pathname.startsWith('/api/playlists')) calls.push({ path: url.pathname, body })
        if (url.pathname.endsWith('/move')) {
          const [id] = body.entry_ids as number[]
          order = order.filter((x) => x !== id - 10)
          order.splice(body.to, 0, id - 10)
        }
        if (url.pathname.endsWith('/remove'))
          order = order.filter((x) => !(body.entry_ids as number[]).includes(x + 10))
      }
      if (url.pathname === '/api/playlists/7/tracks')
        return json({
          items: order.map((t, i) => ({ entry_id: t + 10, position: i, track: track(t) })),
          total: order.length,
        })
      if (url.pathname === '/api/playlists/7')
        return json({
          id: 7,
          name: 'Mix',
          kind: 'manual',
          query: null,
          limit: null,
          track_count: order.length,
          folder_id: null,
          ranked: false,
          has_picture: false,
          cover_album_ids: [],
          created_at: '2026-12-05T10:00:00Z',
          updated_at: '2026-12-05T10:00:00Z',
        })
      return json({})
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/playlists/7']}>
          <Routes>
            <Route path="/playlists/:playlistId" element={<PlaylistPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // A playlist opens as its albums; the tracks and their order are the other view.
    await userEvent.click(await screen.findByRole('radio', { name: 'Tracks' }))
    const list = await screen.findByRole('list', { name: 'Mix tracks' })
    const titles = () =>
      within(list)
        .getAllByRole('link')
        .map((a) => a.textContent)
    expect(titles()).toEqual(['Song 1', 'Song 2', 'Song 3'])
    // Drag handles are keyboard operable (dnd-kit's keyboard sensor).
    expect(screen.getByRole('button', { name: 'Move Song 1, position 1' })).toHaveAttribute(
      'aria-roledescription',
      'sortable',
    )

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'More for Song 1' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => expect(titles()).toEqual(['Song 2', 'Song 1', 'Song 3']))
    expect(calls[0]).toEqual({ path: '/api/playlists/7/tracks/move', body: { entry_ids: [11], to: 1 } })

    await user.click(screen.getByRole('button', { name: 'More for Song 3' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Remove from playlist' }))
    await waitFor(() => expect(titles()).toEqual(['Song 2', 'Song 1']))
    expect(calls[1]).toEqual({ path: '/api/playlists/7/tracks/remove', body: { entry_ids: [13] } })
  })
})
