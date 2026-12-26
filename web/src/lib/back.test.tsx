import { render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

import { back } from './back'

function Open() {
  const [open, setOpen] = useState(true)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Sheet</DialogTitle>
      </DialogContent>
    </Dialog>
  )
}

it('closes an open dialog first', async () => {
  render(<Open />)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(back()).toBe(true)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

it('leaves a selection before the page', () => {
  const clear = vi.fn()
  render(<button data-clear-selection="" onClick={clear} />)
  expect(back()).toBe(true)
  expect(clear).toHaveBeenCalled()
})

it('goes back a page, and on the first page leaves Back to Android', () => {
  window.history.replaceState({ idx: 0 }, '')
  expect(back()).toBe(false)
  window.history.pushState({ idx: 1 }, '')
  const spy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined)
  expect(back()).toBe(true)
  expect(spy).toHaveBeenCalled()
})
