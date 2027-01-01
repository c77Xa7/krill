import { afterEach, expect, it, vi } from 'vitest'

import { slideTo } from './slide'

afterEach(() => void delete document.documentElement.dataset.motion)

it('stretches towards the chosen one and lands on it, or jumps with animations off', () => {
  const el = document.createElement('span')
  const animate = vi.fn<(frames: Keyframe[]) => Animation>()
  el.animate = animate as unknown as typeof el.animate
  const [left, right] = [0, 100].map((x) => ({ x, y: 4, w: 36, h: 36 }))

  slideTo(el, null, left) // the first time it is just there
  expect(el.style.left).toBe('0px')
  expect(animate).not.toHaveBeenCalled()

  slideTo(el, left, right)
  let frames = animate.mock.calls[0][0]
  expect(frames[1]).toMatchObject({ left: '50px', width: '86px', height: '36px' }) // its front has arrived
  expect(frames.at(-1)).toMatchObject({ left: '100px', width: '36px', scale: '1 1' })
  slideTo(el, right, left)
  frames = animate.mock.calls[1][0]
  expect(frames[1]).toMatchObject({ left: '0px', width: '86px' })

  document.documentElement.dataset.motion = 'off'
  slideTo(el, left, right)
  expect(el.style.left).toBe('100px')
  expect(animate).toHaveBeenCalledTimes(2)
})
