import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { SettingsPage } from './settings-page'

// The API client captures fetch when it is created, so stub it once and swap implementations.
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const ROOT = {
  id: 1,
  name: 'Music',
  label: '/Music',
  created_at: '2026-12-04T12:00:00Z',
  last_scan_at: null,
  track_count: 12,
}

function routes(extra: (req: Request) => Response | undefined = () => undefined) {
  const seen: Request[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    seen.push(req)
    const path = new URL(req.url).pathname
    const answer = extra(req)
    if (answer) return answer
    if (path === '/api/library/roots') return json([ROOT])
    if (path === '/api/library/scan-runs') return json([])
    if (path === '/api/library/settings')
      return json({
        scan_interval_minutes: 15,
        watcher_enabled: false,
        audio_extensions: ['flac'],
        folder_art_names: [],
      })
    if (path === '/api/library/mount-folders') {
      const at = new URL(req.url).searchParams.get('folder_id')
      return at
        ? json({ folder_id: 'tok-rock', label: '/Music/Rock', parent_id: 'tok-music', children: [] })
        : json({
            folder_id: 'tok-top',
            label: '/',
            parent_id: null,
            children: [
              { folder_id: 'tok-music', name: 'Music' },
              { folder_id: 'tok-rock', name: 'Rock' },
            ],
          })
    }
    return json({ detail: 'Not found' }, 404)
  })
  return seen
}

function renderSettings() {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => fetchMock.mockReset())

describe('SettingsPage', () => {
  it('lists library folders with their track counts', async () => {
    routes()
    renderSettings()
    // Each area is a card that opens its sections in a dialog, under their own headings.
    await userEvent.click(await screen.findByRole('button', { name: 'Library' }))
    expect(await screen.findByRole('heading', { name: 'Library Folders' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Scanning' })).toBeInTheDocument()
    expect(await screen.findByText('Music')).toBeInTheDocument()
    expect(screen.getByText(/12 tracks/)).toBeInTheDocument()
  })

  it('adds a folder by its folder ID and shows server errors in the dialog', async () => {
    const seen = routes((req) =>
      req.method === 'POST' && req.url.endsWith('/api/library/roots')
        ? json({ detail: 'That folder overlaps the library root “Music”.' }, 422)
        : undefined,
    )
    renderSettings()
    await userEvent.click(await screen.findByRole('button', { name: 'Library' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add folder' }))
    const dialog = (await screen.findAllByRole('dialog')).at(-1) as HTMLElement
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Rock' }))
    expect(await within(dialog).findByText('/Music/Rock')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add this folder' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('overlaps the library root')
    const post = seen.find((r) => r.method === 'POST')
    expect(post).toBeDefined()
    expect(await post?.clone().json()).toEqual({ folder_id: 'tok-rock', name: null })
  })

  it('saves only the setting that was changed', async () => {
    const seen = routes()
    renderSettings()
    await userEvent.click(await screen.findByRole('button', { name: 'File Management' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /Read-only mode/ }))
    await vi.waitFor(() => expect(seen.some((r) => r.method === 'PUT')).toBe(true))
    expect(
      await seen
        .find((r) => r.method === 'PUT')
        ?.clone()
        .json(),
    ).toEqual({ read_only: false })
  })
})
