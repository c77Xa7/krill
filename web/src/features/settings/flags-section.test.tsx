import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { describeRule, tagKey } from '@/features/settings/flag-rules'
import { FlagsSection } from '@/features/settings/flags-section'
import { serverUrlStore, tokenStore } from '@/lib/connection'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('Issue flags', () => {
  it('reads tag names as people type them', () => {
    expect(tagKey(' Album  Artist ')).toBe('albumartist')
    expect(tagKey('year')).toBe('date')
    expect(tagKey('mood')).toBe('mood')
    expect(tagKey('a/b')).toBeNull()
  })

  it('names a rule that was not given a name', () => {
    const filter = { op: 'and' as const, rules: [{ field: 'tag:label', op: 'empty' as const }, { field: 'bitrate', op: 'lt' as const, value: 192000 }] } // prettier-ignore
    expect(describeRule({ when: 'any', filter })).toBe(
      'A track where Label is empty and Bitrate (bps) < 192000',
    )
    expect(describeRule({ when: 'differs', field: 'format' })).toBe('Tracks with a different format')
  })

  it('saves an added tag and an added rule at once', async () => {
    serverUrlStore.set('https://krill.test')
    tokenStore.set('tok')
    let saved: Record<string, unknown> = { rules: ['missing_tags'], fields: ['title'] }
    fetchMock.mockImplementation(async (input) => {
      const req = input as Request
      const path = new URL(req.url).pathname
      if (path === '/api/me/settings') return json({ 'ui.flag_rules': saved })
      if (path === '/api/me/settings/ui.flag_rules') {
        saved = (await req.json()).value
        return json({ value: saved })
      }
      if (path === '/api/library/album-flags') return json([{ id: 1, flags: ['x'], missing: [] }])
      return json({ detail: 'Not found' }, 404)
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FlagsSection />
      </QueryClientProvider>,
    )
    await userEvent.click(screen.getByText('Issue Flags')) // folded until pressed
    await userEvent.type(await screen.findByLabelText('Another tag'), 'Album artist, mood{Enter}')
    await waitFor(() => expect(saved.fields).toEqual(['title', 'albumartist', 'mood']))
    await userEvent.click(screen.getByRole('button', { name: 'Add Genre' }))
    await waitFor(() => expect(saved.fields).toEqual(['title', 'albumartist', 'mood', 'genre']))

    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(await screen.findByText('1 album in your library now.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save rule' }))
    await waitFor(() =>
      expect(saved.custom).toMatchObject([{ name: 'A track where Label is empty', when: 'any', on: true }]),
    )
    expect(saved.fields).toHaveLength(4)
  })
})
