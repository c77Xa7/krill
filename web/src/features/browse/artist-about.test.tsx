import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'

import { ArtistAbout } from '@/features/browse/artist-about'
import { getArtistAbout } from '@/features/library/api'

vi.mock('@/features/library/api', () => ({ getArtistAbout: vi.fn() }))

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ArtistAbout id={1} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('folds a long biography, and links only similar artists of the library', async () => {
  vi.mocked(getArtistAbout).mockResolvedValue({
    biography: { text: 'Long. '.repeat(100), url: 'https://en.wikipedia.org/wiki/X' },
    similar: [
      { name: 'Here', artist_id: 5 },
      { name: 'Elsewhere', artist_id: null },
    ],
  })
  show()
  expect(await screen.findByRole('link', { name: 'Here' })).toHaveAttribute('href', '/artists/5')
  expect(screen.queryByRole('link', { name: 'Elsewhere' })).toBeNull()
  expect(screen.getByText('Not in your library: Elsewhere')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
  expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
})

it('shows nothing when there is nothing', async () => {
  vi.mocked(getArtistAbout).mockResolvedValue({ biography: null, similar: [] })
  const { container } = show()
  await vi.waitFor(() => expect(getArtistAbout).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})
