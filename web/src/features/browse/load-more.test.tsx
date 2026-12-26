import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'

import { LoadMore } from './parts'

let seen: ((entries: { isIntersecting: boolean }[]) => void) | undefined

afterEach(() => vi.unstubAllGlobals())

test('loads the next page when it scrolls into view, not while a page is loading', () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: typeof seen) {
        seen = cb
      }
      observe() {}
      disconnect() {}
    },
  )
  const next = vi.fn()
  const { rerender } = render(<LoadMore next={next} loading={false} />, { wrapper: MemoryRouter })
  seen?.([{ isIntersecting: false }])
  expect(next).not.toHaveBeenCalled()
  seen?.([{ isIntersecting: true }])
  expect(next).toHaveBeenCalledOnce()

  seen = undefined
  rerender(<LoadMore next={next} loading={true} />)
  expect(seen).toBeUndefined()
})
