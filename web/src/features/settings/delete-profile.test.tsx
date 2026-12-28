import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'
import { profileStore, type Me } from '@/lib/profile'

import { SignInSection } from './profiles-section'

// The API client captures fetch when it is created, so stub it once and swap implementations.
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const profile = (id: number, username: string, sign_in: string, is_owner = false) => ({
  id,
  username,
  sign_in,
  is_owner,
  access: is_owner ? 'delete' : 'read',
  biometrics: [],
})
const OWNER = profile(1, 'owner', 'password', true)

/** Opens the dialog as the owner; returns what is sent to delete the profile. */
async function open(others: ReturnType<typeof profile>[], status = 204) {
  const sent: unknown[] = []
  fetchMock.mockImplementation(async (input) => {
    const req = input as Request
    if (!req.url.endsWith('/me/delete')) return Response.json([OWNER, ...others])
    sent.push(await req.json())
    return status === 204
      ? new Response(null, { status })
      : Response.json({ detail: 'Not Found' }, { status })
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/settings']}>
        <Routes>
          <Route path="/settings" element={<SignInSection />} />
          <Route path="/login" element={<p>Sign-in page</p>} />
          <Route path="/setup" element={<p>First run</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Delete my profile' }))
  const dialog = within(screen.getByRole('dialog'))
  const go = () => user.click(dialog.getByRole('button', { name: 'Delete my profile' }))
  return { sent, user, dialog, go }
}

beforeEach(() => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  profileStore.set(OWNER as unknown as Me)
})

it('has an owner choose who takes over, from those with a sign-in', async () => {
  const { sent, user, dialog, go } = await open([profile(2, 'kid', 'pin'), profile(3, 'guest', 'none')])
  await go()
  expect(dialog.getByRole('alert')).toHaveTextContent('Choose who becomes the owner.')
  expect(dialog.queryByRole('option', { name: 'guest' })).toBeNull()
  await user.selectOptions(dialog.getByLabelText('New owner'), 'kid')
  await go()
  expect(dialog.getByRole('alert')).toHaveTextContent('Enter your password.')
  expect(sent).toEqual([])
  await user.type(dialog.getByLabelText('Current password'), 'secret words')
  await go()
  expect(await screen.findByText('Sign-in page')).toBeInTheDocument()
  expect(sent).toEqual([{ current: 'secret words', new_owner_id: 2 }])
  expect(tokenStore.get()).toBeNull()
  expect(profileStore.get()).toBeNull()
})

it('goes to the first run when the only one leaves', async () => {
  const { sent, user, dialog, go } = await open([])
  expect(dialog.getByText(/setup code from the server/)).toBeInTheDocument()
  await user.type(dialog.getByLabelText('Current password'), 'secret words')
  await go()
  expect(await screen.findByText('First run')).toBeInTheDocument()
  expect(sent).toEqual([{ current: 'secret words', new_owner_id: null }])
})

it('says so when the server is older than the app, and stays signed in', async () => {
  const { user, dialog, go } = await open([], 404)
  await user.type(dialog.getByLabelText('Current password'), 'secret words')
  await go()
  await waitFor(() => expect(dialog.getByRole('alert')).toHaveTextContent('too old'))
  expect(tokenStore.get()).toBe('tok')
})
