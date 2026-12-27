import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { LOCAL, serverUrlStore, tokenStore } from '@/lib/connection'

import { DesktopSection } from './desktop-section'
import { UpdatesSection } from './updates-section'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

function setup(offered: string | null, onGitHub?: string) {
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
    async (to) =>
      new Response(
        JSON.stringify(
          new Request(to).url.startsWith('https://api.github.com/')
            ? { tag_name: onGitHub }
            : { available: !!offered, version: offered, size: 1, url: '/download/windows.exe' },
        ),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  )
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UpdatesSection />
      <DesktopSection />
    </QueryClientProvider>,
  )
  return calls
}

afterEach(() => {
  fetchMock.mockReset()
  localStorage.removeItem('krill.checkUpdates')
  clearMocks()
  delete (globalThis as { isTauri?: boolean }).isTauri
})

describe('Settings → Windows app', () => {
  it('is not shown in a browser', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UpdatesSection />
        <DesktopSection />
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('offers a newer installer from the server and opens it in the browser', async () => {
    const calls = setup('0.10.0')
    await userEvent.click(await screen.findByRole('button', { name: 'Download update' }))
    expect(screen.getByRole('status')).toHaveTextContent('Version 0.10.0 is available.')
    expect(calls).toContainEqual([
      'plugin:opener|open_url',
      { url: 'https://krill.test/download/windows.exe' },
    ])
  })

  it('asks GitHub as Krill opens, and offers what is newer there', async () => {
    const calls = setup('0.1.9', 'v0.3.0')
    await userEvent.click(await screen.findByRole('button', { name: 'Download update' }))
    expect(calls).toContainEqual([
      'plugin:opener|open_url',
      { url: 'https://github.com/c77Xa7/krill/releases/latest/download/Krill-Windows-App.exe' },
    ])
  })

  it('asks GitHub only when told to, with the check on opening off', async () => {
    localStorage.setItem('krill.checkUpdates', 'false')
    setup('0.1.9', 'v0.3.0')
    const check = await screen.findByRole('button', { name: 'Check for updates' })
    await vi.waitFor(() => expect(check).toBeEnabled())
    expect(screen.getByRole('checkbox', { name: 'Check for updates when Krill opens' })).not.toBeChecked()
    const asked = () => fetchMock.mock.calls.filter(([to]) => new Request(to).url.includes('github'))
    expect(asked()).toHaveLength(0)
    await userEvent.click(check)
    expect(await screen.findByRole('button', { name: 'Download update' })).toBeInTheDocument()
    expect(asked()).toHaveLength(1)
  })

  it('works without a server, and says so when GitHub does not answer', async () => {
    setup(null, 'v0.2.0')
    serverUrlStore.set(LOCAL)
    const check = await screen.findByRole('button', { name: 'Check for updates' })
    await vi.waitFor(() => expect(check).toBeEnabled())
    await userEvent.click(check)
    expect(await screen.findByText('You have the newest version.')).toBeInTheDocument()
    fetchMock.mockRejectedValue(new TypeError('offline'))
    await userEvent.click(check)
    expect(await screen.findByText(/GitHub could not be asked/)).toBeInTheDocument()
  })

  it('starts with Windows', async () => {
    const calls = setup('0.1.9')
    const box = screen.getByRole('checkbox', { name: /Start with Windows/ })
    await vi.waitFor(() => expect(box).toBeEnabled())
    await userEvent.click(box)
    expect(box).toBeChecked()
    expect(calls.map(([c]) => c)).toContain('plugin:autostart|enable')
  })
})
