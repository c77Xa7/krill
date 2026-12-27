import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { GenresInput } from './fields'

const term = (name: string, tracks: number, mixes = 0) => ({
  id: null,
  kind: 'genre',
  name,
  tracks,
  mixes,
  stations: 0,
})

function Harness() {
  const [value, setValue] = useState<string[]>([])
  return (
    <>
      <GenresInput value={value} onChange={setValue} />
      <output>{value.join('|')}</output>
    </>
  )
}

it('parts genres at ";", and suggests only genres in use, in the look of the tag editors', async () => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  const terms = [term('Techno', 9), term('Gabber', 0, 1), term('Left Over', 0)]
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(terms), { headers: { 'Content-Type': 'application/json' } })) // prettier-ignore
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness />
    </QueryClientProvider>,
  )
  const box = screen.getByRole('combobox', { name: 'Genres' })
  await userEvent.click(box)
  expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Techno', 'Gabber'])
  await userEvent.type(box, 'New Thing, tec{ArrowDown}{Enter}')
  expect(box).toHaveValue('New Thing; Techno')
  expect(screen.getByRole('status')).toHaveTextContent('New Thing|Techno')
})
