import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { queryTracks } from '@/features/library/api'
import {
  DEFAULT_LAYOUT,
  cellContent,
  parseLayout,
  virtualColumns,
  withVirtual,
} from '@/features/tracks/columns'
import { getVirtualTags, parseVirtualTags, virtualLabel } from '@/features/tracks/virtual-tags'
import { VirtualTagsDialog } from '@/features/tracks/virtual-tags-dialog'
import { savedSettings } from '@/lib/user-settings'

vi.mock('@/features/library/api', async (original) => ({ ...(await original()), queryTracks: vi.fn() }))
vi.mock('@/features/auth/api', async (original) => ({
  ...(await original()),
  call: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/connection', async (original) => ({
  ...(await original()),
  getClient: () => ({ PUT: vi.fn() }),
}))

const DECADE = { name: 'Decade', pattern: '{decade}s' }
beforeEach(() => savedSettings.set({}))

it('adds virtual columns to a layout saved before, and drops removed ones', () => {
  const defaults = withVirtual(DEFAULT_LAYOUT, [DECADE], false)
  const l = parseLayout({ order: ['title', 'virtual:{old}'], hidden: [] }, defaults)
  expect(l.order.at(-1)).toBe('virtual:{decade}s')
  expect(l.order).not.toContain('virtual:{old}')
  expect(l.hidden).not.toContain('virtual:{decade}s')
  expect(withVirtual(DEFAULT_LAYOUT, [DECADE], true).hidden).toContain('virtual:{decade}s')
  const row = { virtual: ['1990s'] } as Parameters<typeof cellContent>[1]
  expect(cellContent(virtualColumns([DECADE])[0], row)).toBe('1990s')
})

it('reads only whole virtual tags from the settings', () => {
  expect(parseVirtualTags([DECADE, { name: 'x' }, null, 3])).toEqual([DECADE])
  expect(parseVirtualTags('x')).toEqual([])
})

it('adds one once the server has shown what it gives', async () => {
  vi.mocked(queryTracks).mockResolvedValue({
    items: [{ id: 1, title: 'Alpha', virtual: ['1990s'] }],
  } as unknown as Awaited<ReturnType<typeof queryTracks>>)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VirtualTagsDialog open onClose={() => {}} />
    </QueryClientProvider>,
  )
  expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  await userEvent.type(screen.getByLabelText('Name'), 'Decade')
  await userEvent.type(screen.getByLabelText('Pattern'), '{{decade}s')
  expect(await screen.findByText('1990s')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Add' }))
  expect(getVirtualTags()).toEqual([DECADE])
  expect(virtualLabel('virtual:{decade}s')).toBe('Decade')
  expect(screen.getByRole('button', { name: 'Remove Decade' })).toBeVisible()
})
