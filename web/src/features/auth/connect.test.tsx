import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { accessKeyStore, getClient, serverIdStore, serverUrlStore, tokenStore } from '@/lib/connection'
import * as platform from '@/lib/platform'
import { onOtherProfile, profileStore } from '@/lib/profile'

import { connect } from './api'
import { ConnectPage } from './connect-page'

// The API client captures fetch when it is created, so stub it once and swap implementations.
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

// The plugin is a proxy, which cannot be spied on.
const native = vi.hoisted(() => ({ getKept: vi.fn(), leaveServer: vi.fn() }))
vi.mock('@/lib/platform', async (load) => ({ ...(await load<typeof platform>()), KrillPlayer: native }))

const key = { id: 'abc.access', secret: 's3cret' }
const answer = () =>
  fetchMock.mockImplementation(async () => Response.json({ setup_required: false }, { status: 200 }))
const lastRequest = () => fetchMock.mock.calls.at(-1)?.[0] as unknown as Request

function renderPage() {
  render(
    <MemoryRouter>
      <ConnectPage />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  serverUrlStore.set(null)
  serverIdStore.set(null)
  tokenStore.set(null)
  accessKeyStore.set(null)
})
afterEach(() => {
  fetchMock.mockReset()
  vi.restoreAllMocks()
})

describe('connect with a Cloudflare Access key', () => {
  it('sends the key while trying the address and on every request after', async () => {
    answer()
    await connect('krill.test', key)
    expect(lastRequest().headers.get('CF-Access-Client-Id')).toBe('abc.access')
    await getClient().GET('/api/auth/me')
    expect(lastRequest().headers.get('CF-Access-Client-Id')).toBe('abc.access')
    expect(lastRequest().headers.get('CF-Access-Client-Secret')).toBe('s3cret')
  })

  it('never sends the saved key or token to another address', async () => {
    answer()
    await connect('krill.test', key)
    tokenStore.set('device-token')
    await connect('other.test')
    expect(lastRequest().url).toBe('https://other.test/api/auth/status')
    expect(lastRequest().headers.get('CF-Access-Client-Secret')).toBeNull()
    expect(lastRequest().headers.get('Authorization')).toBeNull()
    expect(accessKeyStore.get()).toBeNull()
    expect(tokenStore.get()).toBeNull()
  })

  it('refuses to send a key over plain HTTP', async () => {
    await expect(connect('http://krill.test', key)).rejects.toThrow('https://')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps nothing and mentions the key when Access refuses it', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(connect('krill.test', key)).rejects.toThrow('Cloudflare Access key')
    expect(serverUrlStore.get()).toBeNull()
    expect(accessKeyStore.get()).toBeNull()
  })
})

describe('going to another server', () => {
  const gone = vi.fn()
  onOtherProfile(gone)
  const server = (id?: string) =>
    fetchMock.mockImplementation(async () => Response.json({ setup_required: false, server_id: id }))
  const phone = (kept: { downloads: number; changes: number }) => {
    vi.spyOn(platform, 'isNative').mockReturnValue(true)
    native.getKept.mockResolvedValue(kept)
    native.leaveServer.mockReset().mockImplementation(async () => {
      expect(serverUrlStore.get()).toBe('https://home.test') // before the address changes
    })
    return native.leaveServer
  }
  beforeEach(async () => {
    server('one')
    await connect('home.test')
    profileStore.set({ id: 1, username: 'owner' } as never)
    gone.mockClear()
  })
  afterEach(() => profileStore.set(null))

  it('keeps everything when it is the same server at another address', async () => {
    const leave = phone({ downloads: 3, changes: 0 })
    await connect('tailnet.test')
    expect(serverUrlStore.get()).toBe('https://tailnet.test')
    expect(gone).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })

  it('forgets the queue and the profile, whose number the new one may have too', async () => {
    server('two')
    await connect('other.test')
    expect(gone).toHaveBeenCalledOnce()
    expect(profileStore.get()).toBeNull()
    expect(serverIdStore.get()).toBe('two')
  })

  it('goes by the address when a server has no ID yet', async () => {
    server()
    await connect('home.test')
    expect(gone).not.toHaveBeenCalled()
    await connect('other.test')
    expect(gone).toHaveBeenCalledOnce()
  })

  it('says what the phone would lose, and removes it only when told to', async () => {
    const leave = phone({ downloads: 12, changes: 1 })
    server('two')
    renderPage()
    await userEvent.clear(screen.getByLabelText('Server address'))
    await userEvent.type(screen.getByLabelText('Server address'), 'other.test')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '12 downloaded tracks and 1 play or rating not sent yet',
    )
    expect(serverUrlStore.get()).toBe('https://home.test')
    expect(leave).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove and connect' }))
    await vi.waitFor(() => expect(serverUrlStore.get()).toBe('https://other.test'))
    expect(leave).toHaveBeenCalledOnce()
  })
})

describe('ConnectPage', () => {
  it('starts with the address of the page, and with none in an app, whose page is its own', () => {
    renderPage()
    expect(screen.getByLabelText('Server address')).toHaveValue(window.location.origin)
    cleanup()
    vi.spyOn(platform, 'isAppShell').mockReturnValue(true)
    renderPage()
    expect(screen.getByLabelText('Server address')).toHaveValue('')
  })

  it('has the key boxes in the Android app only', () => {
    renderPage()
    expect(screen.queryByText('Cloudflare Access key')).toBeNull()
  })

  it('saves the key typed in the Android app', async () => {
    vi.spyOn(platform, 'isNative').mockReturnValue(true)
    answer()
    renderPage()
    await userEvent.clear(screen.getByLabelText('Server address'))
    await userEvent.type(screen.getByLabelText('Server address'), 'krill.test')
    await userEvent.click(screen.getByText('Cloudflare Access key'))
    await userEvent.type(screen.getByLabelText('Client ID'), 'abc.access')
    await userEvent.type(screen.getByLabelText('Client Secret'), 's3cret')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await vi.waitFor(() => expect(accessKeyStore.get()).toEqual(key))
    expect(serverUrlStore.get()).toBe('https://krill.test')
  })
})
