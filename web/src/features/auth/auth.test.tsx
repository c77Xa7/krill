import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'
import { isOwner, mayDelete, mayEdit, onOtherProfile, profileStore } from '@/lib/profile'

import { keepToken } from './api'
import { LoginPage } from './login-page'
import { validateSetup } from './setup-page'
import { emptySignIn, signInProblem } from './sign-in-fields'

// The API client captures fetch when it is created, so stub it once and swap implementations.
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
      }),
  )
  return fetchMock
}

function renderLogin(state?: { signedOut: true }) {
  serverUrlStore.set('https://krill.test')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function signIn() {
  await userEvent.type(screen.getByLabelText('Username'), 'owner')
  await userEvent.type(screen.getByLabelText('Password or PIN'), 'secret password')
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

const asked = (fetch: typeof fetchMock) =>
  fetch.mock.calls.map(([r]) => new URL((r as unknown as Request).url).pathname)

const STATUS = { setup_required: false, version: '1', open_profiles: [], only_profile: false }
const KID = { id: 7, username: 'kid', is_owner: false, access: 'read' as const, sign_in: 'none' }

/** Answers by path; anything else is a 401. */
function answers(routes: Record<string, unknown>) {
  fetchMock.mockImplementation(async (r) => {
    const body = routes[new URL((r as unknown as Request).url).pathname]
    return new Response(JSON.stringify(body ?? { detail: 'No' }), {
      status: body ? 200 : 401,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

afterEach(() => {
  fetchMock.mockReset()
  tokenStore.set(null)
  profileStore.set(null)
  localStorage.removeItem('krill.biometrics')
})

describe('LoginPage', () => {
  it('stores the token on success', async () => {
    const fetch = mockFetch(200, { token: 'tok', expires_at: null })
    renderLogin()
    await signIn()
    expect(tokenStore.get()).toBe('tok')
    expect(asked(fetch)).toContain('/api/auth/login')
  })

  it('shows a clear error for wrong credentials', async () => {
    mockFetch(401, { detail: 'Incorrect username or password' })
    renderLogin()
    await signIn()
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect username, password or PIN.')
    expect(tokenStore.get()).toBeNull()
  })

  it('explains rate limiting', async () => {
    mockFetch(429, { detail: 'Too many login attempts' }, { 'Retry-After': '120' })
    renderLogin()
    await signIn()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many sign-in attempts. Try again in 2 min.',
    )
  })

  it('lets the password be revealed', async () => {
    renderLogin()
    const input = screen.getByLabelText('Password or PIN')
    expect(input).toHaveAttribute('type', 'password')
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(input).toHaveAttribute('type', 'text')
  })
})

describe('profiles', () => {
  const open = { ...STATUS, open_profiles: [{ id: 7, username: 'kid' }] }
  const routes = { '/api/auth/open': { token: 'tok', expires_at: null }, '/api/auth/me': KID }

  it('offers those that need no sign-in, without going in by itself', async () => {
    answers({ '/api/auth/status': open, ...routes })
    renderLogin()
    const button = await screen.findByRole('button', { name: 'Continue as kid' })
    expect(tokenStore.get()).toBeNull()
    await userEvent.click(button)
    expect(tokenStore.get()).toBe('tok')
    await waitFor(() => expect(profileStore.get()).toEqual(KID))
    expect([mayEdit(), mayDelete(), isOwner()]).toEqual([false, false, false])
    profileStore.set({ ...KID, access: 'edit' })
    expect([mayEdit(), mayDelete(), isOwner()]).toEqual([true, false, false])
  })

  it('goes straight in when there is only one, but not after signing out', async () => {
    answers({ '/api/auth/status': { ...open, only_profile: true }, ...routes })
    renderLogin({ signedOut: true })
    await screen.findByRole('button', { name: 'Continue as kid' })
    expect(tokenStore.get()).toBeNull()
    cleanup()
    renderLogin()
    await waitFor(() => expect(tokenStore.get()).toBe('tok'))
  })

  it('forgets biometrics the server no longer knows', async () => {
    const saved = [{ server: 'https://krill.test', profileId: 7, username: 'kid', id: 'AAAA' }]
    localStorage.setItem('krill.biometrics', JSON.stringify(saved))
    const bytes = new Uint8Array([1, 2, 3]).buffer
    const response = { signature: bytes, clientDataJSON: bytes, authenticatorData: bytes }
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { credentials: { value: { get: async () => ({ response }) } } }),
    )
    answers({ '/api/auth/status': STATUS, '/api/auth/biometrics/challenge': { challenge: 'sign this' } })
    renderLogin()
    await userEvent.click(await screen.findByRole('button', { name: 'kid with biometrics' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No')
    expect(screen.queryByRole('button', { name: 'kid with biometrics' })).toBeNull()
  })

  it('tells when somebody else is in', () => {
    profileStore.set(KID)
    const other = vi.fn()
    onOtherProfile(other)
    tokenStore.set(null)
    profileStore.set({ ...KID, access: 'edit' })
    expect(other).not.toHaveBeenCalled()
    profileStore.set({ ...KID, id: 8 })
    expect(other).toHaveBeenCalledOnce()
  })
})

describe('signInProblem', () => {
  const values = { ...emptySignIn('pin'), secret: '0420', repeat: '0420' }
  it.each([
    [values, null],
    [{ ...values, repeat: '0421' }, 'The PINs don’t match.'],
    [{ ...values, secret: '042', repeat: '042' }, 'A PIN has 4 digits.'],
    [{ ...values, signIn: 'password' as const }, 'Use at least 8 characters for the password.'],
    [emptySignIn('none'), 'Tick the box to say you understand the risk.'],
    [{ ...emptySignIn('none'), accepted: true }, null],
  ])('%o', (v, problem) => expect(signInProblem(v)).toBe(problem))
})

describe('validateSetup', () => {
  it('accepts a valid owner', () => {
    expect(validateSetup('ABCD-2345', 'owner', 'long enough', 'long enough')).toEqual({})
  })
  it('reports each problem on its own field', () => {
    expect(validateSetup(' ', 'bad name!', 'short', 'other')).toEqual({
      code: expect.any(String),
      username: expect.any(String),
      password: expect.any(String),
      confirm: expect.any(String),
    })
  })
})

describe('keepToken on Android', () => {
  it('trades the session token for a device token and ends the session', async () => {
    serverUrlStore.set('https://krill.test')
    fetchMock.mockImplementation(async (input) => {
      const req = input as unknown as Request
      const body = req.url.endsWith('/device-tokens')
        ? { id: 1, name: 'Krill for Android', created_at: '', last_used_at: null, token: 'device' }
        : {}
      return new Response(JSON.stringify(body), {
        status: req.url.endsWith('/logout') ? 204 : 201,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    await keepToken('session', 'Krill for Android')
    const calls = fetchMock.mock.calls.map(([r]) => {
      const req = r as unknown as Request
      return [req.url.replace('https://krill.test', ''), req.headers.get('Authorization')]
    })
    expect(calls).toEqual([
      ['/api/auth/device-tokens', 'Bearer session'],
      ['/api/auth/logout', 'Bearer session'],
    ])
    expect(tokenStore.get()).toBe('device')
  })
})
