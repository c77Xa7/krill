import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'

import { listPlans } from '@/features/plans/api'

import { PlansToReview } from './plans-list'

vi.mock('@/features/plans/api', () => ({ listPlans: vi.fn() }))

const plan = (id: number, status: string, title: string) => ({
  id,
  status,
  title,
  counts: { total: 2 },
  created_at: '2026-12-10T12:00:00Z',
})

function renderList() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PlansToReview />
    </QueryClientProvider>,
  )
}

describe('PlansToReview', () => {
  it('lists plans waiting for review, partly applied and failed', async () => {
    vi.mocked(listPlans).mockImplementation(async (status) => {
      const rows = {
        draft: [plan(3, 'draft', 'Assistant proposal')],
        partial: [],
        failed: [plan(1, 'failed', 'Organise 2 tracks')],
      }[status]
      return rows as never
    })
    renderList()
    expect(await screen.findByRole('heading', { name: 'Waiting for Review and Failed' })).toBeVisible()
    expect(screen.getByRole('button', { name: /Assistant proposal.*To review/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Organise 2 tracks.*Failed/ })).toBeVisible()
    expect(listPlans).toHaveBeenCalledWith('draft')
  })

  it('shows nothing when no plan needs the user', async () => {
    vi.mocked(listPlans).mockResolvedValue([] as never)
    renderList()
    await vi.waitFor(() => expect(listPlans).toHaveBeenCalled())
    expect(screen.queryByRole('heading')).toBeNull()
  })
})
