import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Toaster } from '@/components/ui/sonner'
import { toast, toastStyle } from '@/lib/toast'

afterEach(() => document.body.replaceChildren())

it('shows one toast at a time, with how many wait', async () => {
  render(<Toaster />)
  let job: string | number = 0
  act(() => {
    job = toast.loading('Renaming', { duration: Infinity })
    toast.success('First', { duration: 200 })
    toast.success('Second', { duration: 200 })
  })
  // The messages come before the running job.
  await screen.findByText('First')
  expect(screen.queryByText('Second')).toBeNull()
  expect(screen.getAllByText('2').length).toBeGreaterThan(0)
  await screen.findByText('Second')
  await screen.findByText('Renaming')
  await waitFor(() => expect(screen.queryByText('Second')).toBeNull())
  expect(screen.queryByText(/more waiting/)).toBeNull()

  act(() => void toast.success('Renamed', { id: job, duration: 200 }))
  await screen.findByText('Renamed')
  await waitFor(() => expect(screen.queryByText('Renamed')).toBeNull())
})

/** A swipe or the × of the toast on screen, as sonner reports it. */
const close = () => act(() => screen.getByRole('button', { name: 'Close toast' }).click())

it('keeps a running job out of the way once it is closed, until it ends', async () => {
  render(<Toaster />)
  let job: string | number = 0
  act(() => void (job = toast.loading('Moving', { duration: Infinity })))
  await screen.findByText('Moving')
  close()
  await waitFor(() => expect(screen.queryByText('Moving')).toBeNull())
  act(() => void toast.loading('Moving', { id: job, duration: Infinity }))
  expect(screen.queryByText('Moving')).toBeNull()
  act(() => void toast.success('Moved', { id: job, duration: 200 }))
  await screen.findByText('Moved')
  await waitFor(() => expect(screen.queryByText('Moved')).toBeNull())
})

describe('as a bubble', () => {
  beforeEach(() => act(() => toastStyle.set('bubble')))
  afterEach(() => act(() => toastStyle.set('toast')))
  const circle = () => screen.queryByRole('button', { name: /Show details/ })

  it('counts a job down, opens and closes on demand, and ends as a tick', async () => {
    render(<Toaster />)
    const id = 'job'
    const at = (done: number) =>
      act(() => void toast.loading('Tagging', { id, duration: Infinity, progress: { done, total: 10 } }))
    at(3)
    expect(circle()).toHaveTextContent('7 left')
    expect(screen.queryByRole('button', { name: 'Close toast' })).toBeNull()
    at(4)
    expect(circle()).toHaveTextContent('6 left')

    act(() => circle()?.click())
    await screen.findByRole('button', { name: 'Close toast' })
    expect(circle()).toBeNull()
    at(5) // it stays open while it goes on
    expect(circle()).toBeNull()
    close()
    expect(circle()).toHaveTextContent('5 left')

    act(() => void toast.success('Tagged', { id, duration: 200 }))
    expect(circle()).toHaveTextContent('Tagged, done')
    await waitFor(() => expect(circle()).toBeNull())
  })

  it('opens a job that failed, and leaves messages as toasts beside the bubble', async () => {
    render(<Toaster />)
    act(() => {
      toast.loading('Converting', { id: 'job', duration: Infinity, progress: { done: 0, total: 2 } })
      toast.info('This track has no label.', { duration: 200 })
    })
    await screen.findByText('This track has no label.')
    expect(circle()).toHaveTextContent('2 left')
    act(() => void toast.error('The disk is full', { id: 'job', duration: 200 }))
    await screen.findByText('The disk is full')
    expect(circle()).toBeNull()
    await waitFor(() => expect(screen.queryByText('The disk is full')).toBeNull())
  })
})
