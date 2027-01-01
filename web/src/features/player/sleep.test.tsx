import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { player } from '@/features/player'
import { setSleep, sleepAt } from '@/features/player/sleep'
import { SleepButton } from '@/features/player/sleep-button'

describe('sleep timer', () => {
  afterEach(() => {
    setSleep(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('pauses after the minutes chosen, and not once it is turned off', () => {
    vi.useFakeTimers()
    const pause = vi.spyOn(player, 'pause')
    setSleep(30)
    vi.advanceTimersByTime(29 * 60_000)
    expect(pause).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(pause).toHaveBeenCalledOnce()
    expect(sleepAt.get()).toBeNull()
    setSleep(15)
    setSleep(null)
    vi.advanceTimersByTime(3_600_000)
    expect(pause).toHaveBeenCalledOnce()
  })

  it('is set from its menu, which says when it stops', async () => {
    render(<SleepButton />)
    await userEvent.click(screen.getByRole('button', { name: 'Sleep timer' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'When this track ends' }))
    expect(player.getState().stopAfter).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Sleep timer, stops after this track' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'In 45 minutes' }))
    expect(player.getState().stopAfter).toBe(false)
    expect(screen.getByRole('button', { name: /^Sleep timer, pauses at \d/ })).toBeInTheDocument()
  })
})
