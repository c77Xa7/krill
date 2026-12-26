import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Label } from '@/features/labels/api'
import { LabelsPage, sortLabels } from '@/features/labels/labels-page'
import { serverUrlStore, tokenStore } from '@/lib/connection'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
const label = (name: string, album_count: number, track_count: number): Label => ({
  name,
  album_count,
  track_count,
  has_image: false,
})
const LABELS = [label('warp', 2, 20), label('Ninja Tune', 5, 40), label('Hyperdub', 2, 30)]
let served: Label[] = LABELS

beforeEach(() => {
  served = LABELS
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const path = new URL((input as Request).url).pathname
    if (path === '/api/labels') return json(served)
    return json({})
  })
})

describe('sortLabels', () => {
  it('sorts by name, ignoring case, or by count with ties by name', () => {
    expect(sortLabels(LABELS, 'name', false).map((l) => l.name)).toEqual(['Hyperdub', 'Ninja Tune', 'warp'])
    expect(sortLabels(LABELS, 'name', true).map((l) => l.name)).toEqual(['warp', 'Ninja Tune', 'Hyperdub'])
    expect(sortLabels(LABELS, 'album_count', true).map((l) => l.name)).toEqual([
      'Ninja Tune',
      'Hyperdub',
      'warp',
    ])
    expect(sortLabels(LABELS, 'track_count', false).map((l) => l.name)).toEqual([
      'warp',
      'Hyperdub',
      'Ninja Tune',
    ])
    const names = (desc: boolean) =>
      sortLabels(LABELS, 'favourite', desc, (n) => n === 'Ninja Tune').map((l) => l.name)
    expect(names(false)).toEqual(['Ninja Tune', 'Hyperdub', 'warp'])
    expect(names(true)).toEqual(['Ninja Tune', 'warp', 'Hyperdub'])
  })
})

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/labels']}>
        <LabelsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('LabelsPage', () => {
  it("draws a large library's labels a batch at a time", async () => {
    served = Array.from({ length: 130 }, (_, i) => label(`Label ${String(i).padStart(3, '0')}`, 1, 1))
    renderPage()
    const grid = await screen.findByRole('list', { name: 'Labels' })
    expect(within(grid).getAllByRole('link')).toHaveLength(60)
    await userEvent.click(screen.getByRole('button', { name: /Load more/i }))
    expect(within(grid).getAllByRole('link')).toHaveLength(120)
  })

  it('shows the labels in the cover grid, with sort and grid options', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/labels']}>
          <LabelsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const grid = await screen.findByRole('list', { name: 'Labels' })
    expect(
      within(grid)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/labels/Hyperdub', '/labels/Ninja%20Tune', '/labels/warp'])
    await userEvent.click(screen.getByRole('button', { name: 'View options' }))
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      expect.stringMatching(/^ ?Sort…/),
      expect.stringMatching(/^ ?Grid options…/),
    ])
    expect(screen.getByRole('menuitemcheckbox', { name: 'Favourites only' })).toBeInTheDocument()
  })
})
