import { useCallback, useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router'

import { motionOff } from '@/lib/motion'
import { isPhoneLayout } from '@/lib/phone'

const FAR = 130 // px: pulled past this, letting go closes the page
const FLICK = 0.5 // px per ms: a quick flick closes it from less
const SLOP = 15 // px a browser holds back before it reports a finger as moving
const BACK = 220 // ms, for the picture to go back to its place

/** Phones: an item's picture pulled down from the top of its page takes the page with it, as now
 * playing does: the picture follows the finger and shrinks while the rest fades. Let go, it flies
 * back into the grid from there (item-transition.ts). Returns the clean-up. */
export function startSwipeClose(hero: HTMLElement, leave: () => void) {
  let from: { x: number; y: number } | null = null
  let dragging = false
  let pulled = 0
  let speed = 0
  let last = { y: 0, at: 0 }
  let rest: HTMLElement[] = []

  function grab(x: number, y: number) {
    dragging = true
    const box = hero.getBoundingClientRect()
    hero.style.transformOrigin = `${x - box.x}px ${y - box.y}px` // it shrinks towards the finger
    hero.style.zIndex = '10'
    // Everything on the page but the picture.
    rest = []
    for (let el = hero; el.parentElement && !el.hasAttribute('data-page'); el = el.parentElement)
      for (const other of el.parentElement.closest('[data-page]') ? el.parentElement.children : [])
        if (other !== el) rest.push(other as HTMLElement)
    for (const el of [hero, ...rest]) el.style.transition = 'none'
  }
  function draw(x: number, y: number) {
    pulled = y
    const k = Math.min(1, y / (window.innerHeight * 0.5))
    hero.style.transform = `translate(${x}px, ${y}px) scale(${1 - 0.45 * k})`
    rest.forEach((el) => (el.style.opacity = String(Math.max(0, 1 - k * 2.2))))
  }
  function putBack() {
    const all = [hero, ...rest]
    const ms = motionOff() ? 0 : BACK
    all.forEach((el) => (el.style.transition = `transform ${ms}ms ease-out, opacity ${ms}ms ease-out`))
    hero.style.transform = ''
    rest.forEach((el) => (el.style.opacity = ''))
    setTimeout(() => {
      if (!dragging)
        all.forEach((el) => ['transition', 'transform-origin', 'z-index'].forEach((p) => el.style.removeProperty(p))) // prettier-ignore
    }, ms)
  }

  const start = (e: TouchEvent) => {
    const top = (document.scrollingElement?.scrollTop ?? 0) <= 0
    from =
      e.touches.length === 1 && top && isPhoneLayout()
        ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
        : null
  }
  const move = (e: TouchEvent) => {
    if (!from) return
    const { clientX: x, clientY: y } = e.touches[0]
    if (!dragging) {
      // Up or sideways is the page's own scrolling, or nothing.
      if (y <= from.y || Math.abs(x - from.x) > y - from.y) return void (from = null)
      // From where the finger is now: the browser's slop would otherwise make it jump.
      from = { x, y: Math.min(y, from.y + SLOP) }
      last = { y, at: e.timeStamp }
      speed = 0
      grab(x, y)
    }
    if (e.cancelable) e.preventDefault()
    const ms = e.timeStamp - last.at
    if (ms > 0) speed = (y - last.y) / ms
    last = { y, at: e.timeStamp }
    draw(x - from.x, Math.max(0, y - from.y))
  }
  const end = (e: TouchEvent) => {
    if (!from || !dragging) return
    from = null
    dragging = false
    // A finger that stopped before it lifted is no flick.
    const flick = e.timeStamp - last.at < 80 && Math.abs(speed) > FLICK
    if (e.type !== 'touchcancel' && (flick ? speed > 0 : pulled > FAR)) leave()
    else putBack()
  }
  hero.addEventListener('touchstart', start, { passive: true })
  hero.addEventListener('touchmove', move, { passive: false })
  hero.addEventListener('touchend', end)
  hero.addEventListener('touchcancel', end)
  return () => {
    hero.removeEventListener('touchstart', start)
    hero.removeEventListener('touchmove', move)
    hero.removeEventListener('touchend', end)
    hero.removeEventListener('touchcancel', end)
  }
}

/** The ref for a page's picture (`data-hero`): pulling it down goes back to where it was opened. */
export function useSwipeClose() {
  const navigate = useNavigate()
  const leave = useRef(() => {})
  useLayoutEffect(() => {
    leave.current = () => {
      if ((window.history.state as { idx?: number } | null)?.idx) void navigate(-1)
      else void navigate('/albums')
    }
  })
  return useCallback((hero: HTMLElement | null) => {
    if (hero) return startSwipeClose(hero, () => leave.current())
  }, [])
}
