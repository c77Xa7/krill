import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { PlayAll } from './play-all'

const player = { toggle: vi.fn(), playTracks: vi.fn(), setShuffle: vi.fn() }
let state = { queue: { items: [] as { track: { id: number } }[], index: -1 }, status: 'idle' }
vi.mock('@/features/player', () => ({
  playable: (t: unknown) => t,
  get player() {
    return player
  },
  usePlayer: () => state,
}))

const tracks = [{ id: 1 }, { id: 2 }] as Parameters<typeof PlayAll>[0]['tracks']
beforeEach(() => vi.clearAllMocks())

it('plays the list when something else is current', async () => {
  state = { queue: { items: [{ track: { id: 9 } }], index: 0 }, status: 'playing' }
  render(<PlayAll tracks={tracks} label="“A”" />)
  await userEvent.click(screen.getByRole('button', { name: 'Play “A”' }))
  expect(player.playTracks).toHaveBeenCalledWith(tracks)
})

it('pauses, and resumes instead of starting again, while one of its tracks is current', async () => {
  state = { queue: { items: [{ track: { id: 2 } }], index: 0 }, status: 'playing' }
  const { rerender } = render(<PlayAll tracks={tracks} label="“A”" />)
  await userEvent.click(screen.getByRole('button', { name: 'Pause “A”' }))
  state = { ...state, status: 'paused' }
  rerender(<PlayAll tracks={tracks} label="“A”" />)
  await userEvent.click(screen.getByRole('button', { name: 'Play “A”' }))
  expect(player.toggle).toHaveBeenCalledTimes(2)
  expect(player.playTracks).not.toHaveBeenCalled()
})
