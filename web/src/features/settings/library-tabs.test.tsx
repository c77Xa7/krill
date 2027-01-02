import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { putUserSetting } from '@/lib/user-settings'

import { LibraryTabsSection } from './library-tabs'

vi.mock('@/lib/user-settings', () => ({
  getUserSettings: vi.fn(),
  putUserSetting: vi.fn(() => Promise.resolve()),
}))

function renderTabs(settings: Record<string, unknown>) {
  const client = new QueryClient()
  client.setQueryData(['user-settings'], settings)
  render(
    <QueryClientProvider client={client}>
      <LibraryTabsSection />
    </QueryClientProvider>,
  )
}

const order = () =>
  within(screen.getByRole('list', { name: 'Library tabs' }))
    .getAllByRole('checkbox')
    .map((c) => c.closest('label')?.textContent)

describe('LibraryTabsSection', () => {
  it('lists tabs in the saved order, unsaved ones after in the default order', () => {
    renderTabs({ 'ui.tab_order': ['/radio', '/tracks'] })
    expect(order()).toEqual([
      'Radio',
      'Tracks',
      'Albums',
      'Artists',
      'Labels',
      'Playlists',
      'Mixes',
      'New Releases',
    ])
    expect(screen.getByRole('button', { name: 'Move Radio up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move New Releases down' })).toBeDisabled()
  })

  it('moves a tab with the arrow buttons and saves the whole order', async () => {
    renderTabs({})
    await userEvent.click(screen.getByRole('button', { name: 'Move Tracks up' }))
    expect(order().slice(0, 4)).toEqual(['Albums', 'Artists', 'Tracks', 'Labels'])
    expect(putUserSetting).toHaveBeenLastCalledWith('ui.tab_order', [
      '/albums',
      '/artists',
      '/tracks',
      '/labels',
      '/playlists',
      '/radio',
      '/mixes',
      '/new-releases',
    ])
  })

  it('chooses the view Radio opens in, until then the one last used', async () => {
    renderTabs({})
    const views = within(screen.getByRole('radiogroup', { name: 'Radio opens in' }))
    expect(views.getByRole('radio', { name: 'Last used' })).toBeChecked()
    await userEvent.click(views.getByRole('radio', { name: 'Grid' }))
    expect(putUserSetting).toHaveBeenLastCalledWith('ui.radio.opens_in', 'grid')
    expect(views.getByRole('radio', { name: 'Grid' })).toBeChecked()
  })
})
