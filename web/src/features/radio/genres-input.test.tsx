import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { vi } from 'vitest'

import { serverUrlStore, tokenStore } from '@/lib/connection'

import { TagInput } from '@/features/tags/tag-input'

import { GenresInput } from './fields'

const term = (name: string, tracks: number, listed: boolean) => ({
  id: null,
  kind: 'genre',
  name,
  tracks,
  mixes: 0,
  stations: 0,
  listed,
})

function answer(terms: ReturnType<typeof term>[]) {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('tok')
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(terms), { headers: { 'Content-Type': 'application/json' } })) // prettier-ignore
}
const options = async () => (await screen.findAllByRole('option')).map((o) => o.textContent)

function Harness() {
  const [value, setValue] = useState<string[]>([])
  return (
    <>
      <GenresInput value={value} onChange={setValue} />
      <output>{value.join('|')}</output>
    </>
  )
}

it('parts genres at ";", and suggests the chosen list alone, what is in use first', async () => {
  answer([term('acid techno', 0, true), term('Gabber', 3, false), term('Techno', 9, true)])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness />
    </QueryClientProvider>,
  )
  const box = screen.getByRole('combobox', { name: 'Genres' })
  await userEvent.click(box)
  expect(await options()).toEqual(['Techno', 'acid techno'])
  await userEvent.type(box, 'New Thing, tec{ArrowDown}{Enter}')
  expect(box).toHaveValue('New Thing; Techno')
  expect(screen.getByRole('status')).toHaveTextContent('New Thing|Techno')
})

function TagBox() {
  const [value, setValue] = useState('')
  return <TagInput aria-label="Genre" field="genre" value={value} onValue={setValue} />
}

it('suggests the same in the tag editors, names that start with what is typed first', async () => {
  answer([term('deep house', 5, true), term('Gabber', 3, false), term('house', 0, true)])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TagBox />
    </QueryClientProvider>,
  )
  const box = screen.getByRole('combobox', { name: 'Genre' })
  await userEvent.click(box)
  expect(await options()).toEqual(['deep house', 'house'])
  await userEvent.type(box, 'hou')
  expect(await options()).toEqual(['house', 'deep house'])
})

it('suggests the library’s genres while the user’s own list is empty', async () => {
  answer([term('Gabber', 3, false)])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TagBox />
    </QueryClientProvider>,
  )
  await userEvent.click(screen.getByRole('combobox', { name: 'Genre' }))
  expect(await options()).toEqual(['Gabber'])
})
