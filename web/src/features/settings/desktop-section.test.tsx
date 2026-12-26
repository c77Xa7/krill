import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { DesktopSection } from './desktop-section'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

function setup(offered: string | null) {
  ;(globalThis as { isTauri?: boolean }).isTauri = true
  const calls: [string, unknown][] = []
  let autostart = false
  mockIPC((cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'plugin:app|version') return '0.2.0'
    if (cmd === 'plugin:autostart|is_enabled') return autostart
    if (cmd === 'plugin:autostart|enable') autostart = true
    return null
  })
  fetchMock.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({ available: !!offered, version: offered, size: 1, url: '/download/windows.exe' }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  )
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DesktopSection />
    </QueryClientProvider>,
  )
  return calls
}

afterEach(() => {
  clearMocks()
  delete (globalThis as { isTauri?: boolean }).isTauri
})

describe('Settings → Windows app', () => {
  it('is not shown in a browser', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DesktopSection />
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('heading', { name: 'Windows App' })).toBeNull()
  })

  it('offers a newer installer from the server and opens it in the browser', async () => {
    const calls = setup('0.10.0')
    await userEvent.click(await screen.findByRole('button', { name: 'Download update' }))
    expect(screen.getByText('Version 0.10.0 is available.')).toBeInTheDocument()
    expect(calls).toContainEqual([
      'plugin:opener|open_url',
      { url: 'https://krill.test/download/windows.exe' },
    ])
  })

  it('says up to date when the server has the same or an older version, and starts with Windows', async () => {
    const calls = setup('0.1.9')
    expect(await screen.findByText(/up to date/)).toBeInTheDocument()
    const box = screen.getByRole('checkbox', { name: /Start with Windows/ })
    await vi.waitFor(() => expect(box).toBeEnabled())
    await userEvent.click(box)
    expect(box).toBeChecked()
    expect(calls.map(([c]) => c)).toContain('plugin:autostart|enable')
  })
})
