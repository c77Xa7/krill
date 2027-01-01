import { motionOff } from '@/lib/motion'

const FAR = 0.25 // of the way: pulled past this, letting go carries on
const FLICK = 0.5 // px per ms: a quick flick carries on from less
const SLOP = 15 // px a browser holds back before it reports a finger as moving
const MS = 320
const BORDER = 2 // px, the sheet's and the bottom block's outline

/** The finger pulling the mini player up, until now playing is there to follow it. */
export const pullUp: { y: number | null } = { y: null }

const fillOf = (el: Element) => getComputedStyle(el).backgroundColor

type Rect = { x: number; y: number; w: number; h: number }
const mix = (a: number, b: number, p: number) => a + (b - a) * p
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const rect = (el: Element): Rect => {
  const b = el.getBoundingClientRect()
  return { x: b.x, y: b.y, w: b.width, h: b.height }
}

/** Phones: now playing and the mini player as one panel (DESIGN.md 3). `p` is how far it has
 * shrunk: 0 the full screen, where the stylesheet alone places everything, 1 exactly over the mini
 * player. The bottom block's tabs hang from the panel's lower edge and come up with it.
 * `leave` runs once the user has shrunk it all the way. */
export function startMorph(sheet: HTMLElement, leave: () => void) {
  const part = (name: string) => sheet.querySelector<HTMLElement>(`[data-np-${name}]`)
  const scroller = part('scroller')
  const cover = part('cover')
  const mini = part('mini')
  const fades = [...sheet.querySelectorAll<HTMLElement>('[data-np-fade]')]
  const bottom = document.querySelector<HTMLElement>('[data-bottom-bar]')
  const moved = [sheet, scroller, cover, mini, bottom, ...fades].filter((el) => el !== null)

  let p = 1
  let raf = 0
  let geo: ReturnType<typeof measure> | null = null

  // Only this file writes these elements' inline styles.
  const clear = () => moved.forEach((el) => el.removeAttribute('style'))

  function measure() {
    clear()
    const open = rect(sheet)
    const art = cover ? rect(cover) : open
    const bar = bottom?.querySelector('[data-mini-player]')
    const panel = bottom?.firstElementChild
    const fill = { from: fillOf(sheet), to: fillOf(sheet) }
    const at = { x: art.x - open.x - BORDER, y: art.y - open.y - BORDER }
    if (!bar) {
      // Nothing is playing, so there is no mini player: it shrinks away into the tabs' top edge.
      const b = panel ? rect(panel) : { ...open, y: open.y + open.h }
      return { open, closed: { ...b, h: 0 }, art, at, artTo: { x: 0, y: 0, w: 0 }, miniW: 0, fill }
    }
    const b = rect(bar)
    // A bar without a colour of its own shows the block's.
    fill.to = [bar, panel].map((el) => el && fillOf(el)).find((c) => c && c !== 'rgba(0, 0, 0, 0)') ?? fill.to
    const thumb = bar.querySelector('a')?.firstElementChild
    const t = thumb ? rect(thumb) : b
    return {
      open,
      // The block's outline belongs to the panel too; the mini player has its own lower one.
      closed: { x: b.x - BORDER, y: b.y - BORDER, w: b.w + 2 * BORDER, h: b.h + BORDER },
      art,
      at,
      artTo: { x: t.x - b.x, y: t.y - b.y, w: t.w },
      miniW: b.w,
      fill,
    }
  }

  function draw(next: number) {
    p = next
    if (p === 0) {
      geo = null
      return clear()
    }
    geo ??= measure()
    const { open, closed, art, at, artTo, miniW, fill } = geo
    const y = mix(open.y, closed.y, p)
    const h = mix(open.h, closed.h, p)
    // Square at the screen's edges, round as soon as it leaves them, then the block's own corners.
    const top = p < 0.1 ? p * 200 : mix(20, 12, (p - 0.1) / 0.9)
    const foot = Math.min(p * 200, 20, (1 - p) * 80)
    // The bar's colour well before it is as small: the bar that fades in over it changes none.
    const taken = clamp((p - 0.25) / 0.35)
    Object.assign(sheet.style, {
      inset: 'auto',
      left: `${mix(open.x, closed.x, p)}px`,
      top: `${y}px`,
      width: `${mix(open.w, closed.w, p)}px`,
      height: `${h}px`,
      borderRadius: `${top}px ${top}px ${foot}px ${foot}px`,
      backgroundColor:
        taken === 1 ? fill.to : `color-mix(in oklab, ${fill.to} ${taken * 100}%, ${fill.from})`,
    })
    // What is inside keeps its full size, so nothing reflows while the panel closes over it.
    if (scroller)
      Object.assign(scroller.style, {
        inset: '0 auto auto 0',
        width: `${open.w - 2 * BORDER}px`,
        height: `${open.h - 2 * BORDER}px`,
      })
    if (cover)
      Object.assign(cover.style, {
        inset: 'auto',
        left: `${mix(0, artTo.x - at.x, p)}px`,
        top: `${mix(0, artTo.y - at.y, p)}px`,
        width: `${mix(art.w, artTo.w, p)}px`,
        boxShadow: `${6 * (1 - p)}px ${6 * (1 - p)}px 0 var(--shadow)`,
      })
    fades.forEach((el) => (el.style.opacity = String(clamp(1 - p * 2.2))))
    if (mini)
      Object.assign(mini.style, {
        visibility: p > 0.75 && miniW ? 'visible' : 'hidden',
        width: `${miniW}px`,
        opacity: String(clamp((p - 0.75) / 0.25)),
      })
    if (bottom) bottom.style.translate = `0 ${y + h - closed.y - closed.h}px`
  }

  /** Glides to full screen (0) or the mini player (1) from wherever it is. */
  function settle(to: 0 | 1, done?: () => void) {
    cancelAnimationFrame(raf)
    if (p === to || motionOff()) {
      draw(to)
      return done?.()
    }
    const from = p
    let t0 = 0 // the first frame's time, so a slow first render skips none of it
    const step = (now: number) => {
      t0 ||= now
      const k = clamp((now - t0) / MS)
      draw(k === 1 ? to : mix(from, to, 1 - (1 - k) ** 3))
      if (k < 1) raf = requestAnimationFrame(step)
      else done?.()
    }
    raf = requestAnimationFrame(step)
  }

  // --- the finger ----------------------------------------------------------------------------

  let from: { x: number; y: number; p: number } | null = null
  let dragging = false
  let travel = 1
  let speed = 0
  let last = { y: 0, at: 0 }

  function grab(y: number, at: number) {
    cancelAnimationFrame(raf)
    dragging = true
    if (p === 0) geo = measure()
    geo ??= measure()
    travel = Math.max(1, geo.closed.y - geo.open.y)
    last = { y, at }
    speed = 0
  }
  const start = (e: TouchEvent) => {
    const t = e.target as Element
    const ok =
      e.touches.length === 1 &&
      (scroller?.scrollTop ?? 0) <= 0 &&
      !t.closest('input, [role="slider"], [data-no-swipe]')
    from = ok ? { x: e.touches[0].clientX, y: e.touches[0].clientY, p } : null
    dragging = false
  }
  const move = (e: TouchEvent) => {
    if (!from) return
    const { clientX: x, clientY: y } = e.touches[0]
    if (!dragging) {
      // Up or sideways is the page's own scrolling, or nothing.
      if (y <= from.y || Math.abs(x - from.x) > y - from.y) return void (from = null)
      // From where the finger is now: the browser's slop would otherwise make it jump.
      from = { x, y: Math.min(y, from.y + SLOP), p }
      grab(y, e.timeStamp)
    }
    if (e.cancelable) e.preventDefault() // the panel follows the finger instead of scrolling
    const ms = e.timeStamp - last.at
    if (ms > 0) speed = (y - last.y) / ms
    last = { y, at: e.timeStamp }
    draw(clamp(from.p + (y - from.y) / travel))
  }
  const end = (e: TouchEvent) => {
    if (!from || !dragging) return
    const began = from.p
    from = null
    dragging = false
    // A finger that stopped before it lifted is no flick.
    const flick = e.timeStamp - last.at < 80 && Math.abs(speed) > FLICK
    const shrink =
      e.type === 'touchcancel' ? began > 0.5 : flick ? speed > 0 : began > 0.5 ? p > 1 - FAR : p > FAR
    settle(shrink ? 1 : 0, shrink ? leave : undefined)
  }
  sheet.addEventListener('touchstart', start, { passive: true })
  // On the document: a finger that began on the mini player carries on here.
  document.addEventListener('touchmove', move, { passive: false })
  document.addEventListener('touchend', end)
  document.addEventListener('touchcancel', end)

  draw(1)
  if (pullUp.y !== null) {
    from = { x: 0, y: pullUp.y, p: 1 }
    grab(pullUp.y, performance.now())
  }

  return {
    settle,
    /** Whether a finger has it, so nothing else should move it. */
    held: () => dragging,
    stop() {
      cancelAnimationFrame(raf)
      sheet.removeEventListener('touchstart', start)
      document.removeEventListener('touchmove', move)
      document.removeEventListener('touchend', end)
      document.removeEventListener('touchcancel', end)
      clear()
    },
  }
}
