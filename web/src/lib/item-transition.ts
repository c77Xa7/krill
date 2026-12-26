import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Location } from 'react-router'

import { motionOff } from '@/lib/motion'

const WAIT = 300 // ms for the page's data: the old page stays on screen meanwhile
/** An album's, artist's, label's or playlist's own page. */
export const ITEM = /^\/(albums|artists|labels|playlists)\/[^/]+$/

const path = (l: Location | string) => (typeof l === 'string' ? l : l.pathname)
const decoded = (p: string) => {
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

/** Whether going from one page to the other opens an item's page, or leaves one. */
export const opensOrLeavesItem = (from: string, to: string) =>
  decoded(from) !== decoded(to) && (ITEM.test(from) || ITEM.test(to))

/** The item's picture in a grid (`data-tile` in a link to its page), if it is on screen. */
export function findTile(item: string): HTMLElement | undefined {
  const want = decoded(item)
  return [...document.querySelectorAll<HTMLElement>('a[href] [data-tile]')].find((el) => {
    if (decoded(el.closest('a')?.pathname ?? '') !== want) return false
    const b = el.getBoundingClientRect()
    return b.bottom > 0 && b.top < window.innerHeight
  })
}

// Not one on a page kept under this one (kept-pages.tsx).
const findHero = () =>
  document.querySelector<HTMLElement>('[data-page]:not([hidden]) [data-hero]') ?? undefined

/** The page's own picture once its data is here; not if the user has moved on (`stop`) or it is slow. */
async function heroSoon(stop: () => boolean) {
  const until = performance.now() + WAIT
  while (!findHero() && !stop() && performance.now() < until) await new Promise((r) => setTimeout(r, 10))
  return stop() ? undefined : findHero()
}

/** While pictures move, the browser gives every touch to <html>. The first one ends the motion, and
 * what is under it still gets the whole tap. Returns the clean-up. */
function letTouchesThrough(run: ViewTransition) {
  const click = (e: MouseEvent) => {
    const lost = e.target === document.documentElement
    const under = lost ? document.elementFromPoint(e.clientX, e.clientY) : e.target
    const at = { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }
    // Menus open on the press, which went to <html>; links and buttons act on the click.
    under?.dispatchEvent(new PointerEvent('pointerdown', at))
    under?.dispatchEvent(new PointerEvent('pointerup', at))
    if (lost) under?.dispatchEvent(new MouseEvent('click', at))
  }
  const down = () => {
    run.skipTransition()
    document.addEventListener('click', click, { capture: true, once: true })
    // A touch that scrolls or holds has no click: the next one starts afresh.
    document.addEventListener('pointerdown', () => document.removeEventListener('click', click, true), {
      capture: true,
      once: true,
    })
  }
  document.addEventListener('pointerdown', down, { capture: true, once: true })
  return () => document.removeEventListener('pointerdown', down, { capture: true })
}

const settle = (el: Element) =>
  el.getAnimations().forEach((a) => a.effect?.getComputedTiming().endTime !== Infinity && a.finish())

/** Does `change`, and `from` grows into what it opens (`find`), as an album's picture does. Without view
 * transitions, with reduced motion, or when nothing has opened in time, it opens in its own way. */
export function growInto(from: HTMLElement, change: () => void, find: () => HTMLElement | null) {
  if (!('startViewTransition' in document) || motionOff()) return change()
  const root = document.documentElement
  let to: HTMLElement | null = null
  root.dataset.growing = '' // index.css: the bars go with the page, under what opens
  from.style.viewTransitionName = 'item'
  const run = document.startViewTransition(async () => {
    from.style.viewTransitionName = ''
    flushSync(change)
    const until = performance.now() + WAIT
    while (!(to = find()) && performance.now() < until) await new Promise((r) => setTimeout(r, 10))
    if (!to) return run.skipTransition()
    // The menu's way out and the dialog's own way in: this is the animation now.
    document.querySelectorAll('[data-state]').forEach(settle)
    to.style.viewTransitionName = 'item'
  })
  run.ready.catch(() => undefined) // skipped
  void run.finished.finally(letTouchesThrough(run))
  void run.finished.finally(() => {
    delete root.dataset.growing
    if (to) to.style.viewTransitionName = ''
  })
}

/** The page to draw for `target`. Opening an album, artist, label or playlist from its picture in a grid,
 * the picture grows into the one on its page (`data-hero`), and back into the grid if it is on screen
 * there; the old page shows until then. Anything else changes at once, as do browsers without view
 * transitions, reduced motion, and `skip`. */
export function useItemTransition<T extends Location | string>(target: T, skip: boolean): T {
  const [shown, setShown] = useState(target)
  const latest = useRef(target)
  const moving = useRef<HTMLElement>(undefined) // about to be captured
  const wait =
    target !== shown &&
    !skip &&
    'startViewTransition' in document &&
    !motionOff() &&
    document.documentElement.dataset.growing === undefined &&
    opensOrLeavesItem(path(shown), path(target))
  if (target !== shown && !wait) setShown(target)

  useLayoutEffect(() => {
    latest.current = target
    if (!wait) return
    const tile = findTile(path(target))
    const from = tile ?? findHero()
    // Only the drawn page can say there is no picture to move; this redraws before it is painted.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!from) return setShown(target)
    const left = path(shown)
    let to: HTMLElement | undefined
    // A double tap on it would open the page twice; it goes with the old page.
    const link = tile?.closest('a')
    link?.style.setProperty('pointer-events', 'none')
    from.style.viewTransitionName = 'item'
    moving.current = from
    const run = document.startViewTransition(async () => {
      from.style.viewTransitionName = ''
      moving.current = undefined
      flushSync(() => setShown(latest.current))
      to = tile ? await heroSoon(() => latest.current !== target) : findTile(left)
      if (to) to.style.viewTransitionName = 'item'
      else run.skipTransition()
    })
    run.ready.catch(() => undefined) // skipped
    void run.finished.finally(letTouchesThrough(run))
    void run.finished.finally(() => link?.style.removeProperty('pointer-events'))
    // Going back halfway starts the next one from this very picture, which must keep the name.
    void run.finished.finally(() => to && to !== moving.current && (to.style.viewTransitionName = ''))
    // Once per page change: `shown` and `wait` follow from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])
  return target === shown || !wait ? target : shown
}
