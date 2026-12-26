import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Mix } from '@/features/radio/api'
import { MixesPage, sortMixes } from '@/features/radio/mixes-page'
import { sharedMix } from '@/features/radio/shared-mix'
import { serverUrlStore, tokenStore } from '@/lib/connection'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const mix = (id: number, extra: Partial<Mix> = {}): Mix => ({
  id,
  url: `https://www.mixcloud.com/dj/mix-${id}/`,
  source: 'mixcloud',
  title: `Mix ${id}`,
  artist: 'DJ Two',
  show: null,
  image_url: null,
  released: null,
  description: null,
  favourite: false,
  genres: ['House'],
  mood: null,
  style: null,
  tracks: [],
  created_at: `2026-0${id}-01T10:00:00Z`,
  ...extra,
})

const upload = {
  id: 5,
  title: 'Sunrise Session',
  account: 'DJ One',
  account_id: 1,
  permalink_url: 'https://soundcloud.com/djone/sunrise',
  artwork_url: null,
  uploaded_at: '2026-04-01T12:00:00Z',
  duration_ms: 3_600_000,
  genre: 'Techno',
  tags: ['live'],
  description: null,
  playback_count: 10,
  likes_count: 2,
  mix_id: null,
}

let settings: Record<string, unknown>
let info: Record<string, unknown>
const calls: { method: string; path: string }[] = []

beforeEach(() => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  settings = {}
  info = {
    configured: true,
    total: 1,
    accounts: [{ id: 1, name: 'DJ One' }],
    genres: ['Techno'],
    refreshed_at: '2026-12-11T06:00:00Z',
    notes: [],
    refreshing: false,
  }
  calls.length = 0
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const req = input as Request
    const path = new URL(req.url).pathname
    calls.push({ method: req.method, path })
    if (path === '/api/me/settings') return json(settings)
    if (path.startsWith('/api/me/settings/')) return json({ value: 'x' })
    if (path === '/api/mixes/lookup')
      return json({
        url: 'https://soundcloud.com/djone/late',
        source: 'soundcloud',
        title: 'Late Set',
        artist: 'DJ One',
        image_url: 'https://i1.sndcdn.com/a.jpg',
        description: null,
      })
    if (path === '/api/mixes') return json([mix(1), mix(2, { favourite: true })])
    if (path === '/api/soundcloud/feed/info') return json(info)
    if (path === '/api/soundcloud/feed') return json({ items: [upload], total: 1, next_offset: null })
    if (path === '/api/soundcloud/feed/5/save') return json(mix(9, { title: 'Sunrise Session' }))
    return json({ detail: 'not found' }, 404)
  })
})

function renderAt(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/mixes" element={<MixesPage />} />
          <Route path="/settings" element={<p>Settings page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('sortMixes', () => {
  it('sorts by the field either way, with empty values last', () => {
    const a = mix(1, { released: '2026-01-05', title: 'b' })
    const b = mix(2, { released: null, title: 'a' })
    const c = mix(3, { released: '2026-03-01', title: 'C' })
    expect(sortMixes([a, b, c], 'released', true).map((m) => m.id)).toEqual([3, 1, 2])
    expect(sortMixes([a, b, c], 'released', false).map((m) => m.id)).toEqual([1, 3, 2])
    expect(sortMixes([a, b, c], 'title', false).map((m) => m.id)).toEqual([2, 1, 3])
    expect(sortMixes([a, b, c], 'added', true).map((m) => m.id)).toEqual([3, 2, 1])
  })
})

describe('MixesPage', () => {
  it('shows saved mixes in the cover grid, linking to their own site', async () => {
    renderAt('/mixes')
    const grid = await screen.findByRole('list', { name: 'Mixes' })
    const links = within(grid).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      'https://www.mixcloud.com/dj/mix-2/',
      'https://www.mixcloud.com/dj/mix-1/',
    ])
    expect(links[0]).toHaveAttribute('target', '_blank')
    expect(within(grid).getByText('★')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Saved' })).toHaveAttribute('aria-checked', 'true')
  })

  it('opens the view last chosen and remembers a new choice', async () => {
    settings = { 'ui.mixes.view': 'feed' }
    renderAt('/mixes')
    const grid = await screen.findByRole('list', { name: 'Feed' })
    expect(await within(grid).findByRole('link')).toHaveAttribute('href', upload.permalink_url)
    expect(screen.getByRole('radio', { name: 'Feed' })).toHaveAttribute('aria-checked', 'true')

    await userEvent.click(screen.getByRole('radio', { name: 'Saved' }))
    expect(await screen.findByRole('list', { name: 'Mixes' })).toBeInTheDocument()
    await waitFor(() =>
      expect(calls).toContainEqual({ method: 'PUT', path: '/api/me/settings/ui.mixes.view' }),
    )
  })

  it('saves a feed upload to Saved mixes from its menu', async () => {
    renderAt('/mixes?view=feed')
    const grid = await screen.findByRole('list', { name: 'Feed' })
    await userEvent.pointer({ keys: '[MouseRight]', target: await within(grid).findByRole('link') })
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Save to Saved mixes' }))
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', path: '/api/soundcloud/feed/5/save' }))
  })

  it('opens a shared mix in Add a Mix with its details filled in, over either view', async () => {
    sharedMix.set('https://on.soundcloud.com/AbC')
    renderAt('/mixes?view=feed')
    const dialog = await screen.findByRole('dialog', { name: 'Add a Mix' })
    await waitFor(() => expect(within(dialog).getByLabelText('Title')).toHaveValue('Late Set'))
    expect(within(dialog).getByLabelText('Address')).toHaveValue('https://soundcloud.com/djone/late')
    expect(within(dialog).getByLabelText('DJ or artist')).toHaveValue('DJ One')
    expect(within(dialog).getByLabelText('Image address')).toHaveValue('https://i1.sndcdn.com/a.jpg')
    expect(calls).not.toContainEqual({ method: 'POST', path: '/api/mixes' }) // saved only by the user
    await userEvent.keyboard('{Escape}')
    expect(sharedMix.get()).toBeNull()
  })

  it('shows only Saved until a SoundCloud app is set up', async () => {
    info = { ...info, configured: false, accounts: [], total: 0 }
    renderAt('/mixes?view=feed')
    expect(await screen.findByRole('list', { name: 'Mixes' })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Mixes view' })).not.toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Feed' })).not.toBeInTheDocument()
  })

  it('offers to follow an account when there is none', async () => {
    info = { ...info, accounts: [], total: 0 }
    renderAt('/mixes?view=feed')
    expect(await screen.findByRole('heading', { name: 'Follow a SoundCloud Account' })).toBeInTheDocument()
    expect(
      screen.getByRole('textbox', { name: 'SoundCloud profile address or username' }),
    ).toBeInTheDocument()
  })
})
