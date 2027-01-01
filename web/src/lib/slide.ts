import { motionOff } from '@/lib/motion'

export type Box = { x: number; y: number; w: number; h: number }

export const SLIDE_MS = 450

export const boxOf = (el: HTMLElement): Box => ({
  x: el.offsetLeft,
  y: el.offsetTop,
  w: el.offsetWidth,
  h: el.offsetHeight,
})

/** Puts it there at once; one on its way ends there. */
export const place = (el: HTMLElement, b: Box) => void Object.assign(el.style, css(b))

const css = (b: Box) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` })

/** Halfway: the edge that leads is there already, the one behind has half its way to go. */
function stretched(from: Box, to: Box): Box {
  const span = (a: number, aSize: number, b: number, bSize: number) => {
    const start = Math.min(b, (a + b) / 2)
    return [start, Math.max(b + bSize, (a + aSize + b + bSize) / 2) - start]
  }
  const [x, w] = span(from.x, from.w, to.x, to.w)
  const [y, h] = span(from.y, from.h, to.y, to.h)
  return { x, y, w, h }
}

/** Moves the highlight behind a chosen tab or option to the one chosen now: it stretches there and
 * bounces as it lands. Web Animations, as the landing is the same size however far it came.
 * `elapsed`: how long ago it set off, for one drawn again on its way. */
export function slideTo(el: HTMLElement, from: Box | null, to: Box, elapsed = 0) {
  place(el, to)
  el.getAnimations?.().forEach((a) => a.cancel())
  if (!from || elapsed >= SLIDE_MS || motionOff()) return
  if (from.x === to.x && from.y === to.y) return // the same one, resized
  const slide = el.animate?.(
    [
      { ...css(from), scale: '1 1', easing: 'cubic-bezier(0.3, 0, 0.4, 1)' },
      { ...css(stretched(from, to)), scale: '1 0.84', offset: 0.36, easing: 'ease-in' },
      { ...css(to), scale: '0.88 1.08', offset: 0.6, easing: 'ease-in-out' },
      { ...css(to), scale: '1.06 0.95', offset: 0.8, easing: 'ease-in-out' },
      { ...css(to), scale: '1 1' },
    ],
    { duration: SLIDE_MS },
  )
  if (slide && elapsed) slide.currentTime = elapsed
}
