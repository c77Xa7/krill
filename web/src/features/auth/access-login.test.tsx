import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { serverUrlStore } from '@/lib/connection'
import { accessEnded, accessLogin, desktop } from '@/lib/desktop'
import * as platform from '@/lib/platform'

import { AccessBanner } from './access-login'
import { ConnectPage } from './connect-page'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)
const noAnswer = () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

beforeEach(() => {
  serverUrlStore.set(null)
  noAnswer()
  vi.spyOn(platform, 'isDesktop').mockReturnValue(true)
  vi.spyOn(platform, 'isAppShell').mockReturnValue(true)
  vi.spyOn(accessLogin, 'cancel').mockResolvedValue(null)
})
afterEach(() => {
  accessEnded.set(false)
  vi.restoreAllMocks()
})

async function tryAddress() {
  render(
    <MemoryRouter>
      <ConnectPage />
    </MemoryRouter>,
  )
  await userEvent.type(screen.getByLabelText('Server address'), 'krill.test')
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
}

describe('ConnectPage behind Cloudflare Access', () => {
  it('logs in with the browser, then connects by itself', async () => {
    vi.spyOn(desktop, 'accessNeeded').mockResolvedValue(true)
    const start = vi.spyOn(accessLogin, 'start').mockImplementation(async () => {
      fetchMock.mockImplementation(async () => Response.json({ setup_required: false }))
      return true
    })
    await tryAddress()
    await userEvent.click(await screen.findByRole('button', { name: 'Log in with your browser' }))
    await vi.waitFor(() => expect(serverUrlStore.get()).toBe('https://krill.test'))
    expect(start).toHaveBeenCalledExactlyOnceWith('https://krill.test')
  })

  it('can be cancelled and tried again, whatever the cancelled login answers later', async () => {
    vi.spyOn(desktop, 'accessNeeded').mockResolvedValue(true)
    const answers: ((ok: boolean) => void)[] = []
    vi.spyOn(accessLogin, 'start').mockImplementation(() => new Promise((r) => answers.push(r)))
    await tryAddress()
    await userEvent.click(await screen.findByRole('button', { name: 'Log in with your browser' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(accessLogin.cancel).toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Log in with your browser' }))
    answers[0](false)
    await Promise.resolve()
    expect(screen.getByRole('button', { name: 'Waiting for your browser…' })).toBeDisabled()
    expect(serverUrlStore.get()).toBeNull()
  })

  it('shows why a login failed, and keeps the usual message for a server that is down', async () => {
    const needed = vi.spyOn(desktop, 'accessNeeded').mockResolvedValue(false)
    await tryAddress()
    expect(await screen.findByText(/Couldn’t reach the server/)).toBeVisible()
    needed.mockResolvedValue(true)
    vi.spyOn(accessLogin, 'start').mockRejectedValue('The login in the browser took too long. Try again.')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Log in with your browser' }))
    expect(await screen.findByText(/took too long/)).toBeVisible()
  })
})

describe('AccessBanner', () => {
  it('appears when the login has ended and goes after a new one, loading everything again', async () => {
    serverUrlStore.set('https://krill.test')
    const client = new QueryClient()
    const reload = vi.spyOn(client, 'invalidateQueries')
    render(
      <QueryClientProvider client={client}>
        <AccessBanner />
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('status')).toBeNull()
    accessEnded.set(true)
    vi.spyOn(accessLogin, 'start').mockResolvedValue(true)
    await userEvent.click(await screen.findByRole('button', { name: 'Log in with your browser' }))
    await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(reload).toHaveBeenCalled()
  })
})
