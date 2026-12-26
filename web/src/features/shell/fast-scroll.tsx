import { ChevronsUpDown } from 'lucide-react'
import { useEffect, useRef } from 'react'

const SIZE = 56 // px, the handle's height
const SCREENS = 2 // lists shorter than this many screens need no handle
const REST = 1200 // ms it stays after the scrolling stops

/** What scrolls: a box inside the main panel, or on phones mostly the whole page. */
function track(el: Element) {
  const page = el === document.scrollingElement
  const box = el.getBoundingClientRect()
  const edge = (selector: string) => document.querySelector(selector)?.getBoundingClientRect()
  // The page scrolls behind the phone's sticky rows (56: the page's own buttons): keep between them.
  const top = page ? (edge('[data-top-bar]')?.bottom ?? 0) + 56 : box.top
  const bottom = (page && edge('[data-bottom-bar]')?.top) || Math.min(box.bottom, window.innerHeight)
  return {
    top: top + 4,
    room: bottom - top - SIZE - 8,
    right: page ? 0 : window.innerWidth - box.left - el.clientLeft - el.clientWidth,
    max: el.scrollHeight - el.clientHeight,
  }
}

/** A half circle on the right edge while a long list scrolls: held and dragged, it goes through the
 * whole list. In the Android app only: elsewhere the scroll bar does this. A list that loads page by page keeps loading while it is held at the bottom. For the
 * mouse and touch only: the keyboard has Page Down, Home and End. */
export function FastScroll() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handle = ref.current
    if (!handle) return
    let el: Element | null = null
    let hide: ReturnType<typeof setTimeout> | undefined
    let grab: { offset: number; y: number; id: number } | null = null

    const put = (y: number, right: number) => {
      handle.style.translate = `0 ${Math.round(y)}px`
      handle.style.right = `${right}px`
    }
    const show = () => {
      handle.dataset.on = ''
      clearTimeout(hide)
      hide = setTimeout(() => delete handle.dataset.on, REST)
    }
    const follow = () => {
      if (!el || grab) return
      const t = track(el)
      put(t.top + t.room * Math.min(1, Math.max(0, el.scrollTop / t.max)), t.right)
    }
    const onScroll = (e: Event) => {
      if (grab) return
      const at = e.target === document ? document.scrollingElement : (e.target as Element)
      if (!at || (at !== document.scrollingElement && !at.closest('main'))) return
      if (at.scrollHeight < at.clientHeight * (SCREENS + 1)) return
      // A new page starting at its top is no scrolling.
      if (at.scrollTop <= 0 && !('on' in handle.dataset)) return
      el = at
      follow()
      show()
    }
    /** Every frame while held: the list may have grown under a finger that is not moving. */
    const drag = () => {
      if (!grab || !el) return
      if (!el.isConnected) return end()
      const t = track(el)
      const y = Math.min(t.room, Math.max(0, grab.y - grab.offset - t.top))
      const to = (y / t.room) * t.max
      if (Math.abs(el.scrollTop - to) > 1) el.scrollTop = to
      put(t.top + y, t.right)
      requestAnimationFrame(drag)
    }
    const onDown = (e: PointerEvent) => {
      if (!el || e.button !== 0) return
      e.preventDefault()
      handle.setPointerCapture(e.pointerId)
      grab = { offset: e.clientY - handle.getBoundingClientRect().top, y: e.clientY, id: e.pointerId }
      handle.dataset.held = ''
      clearTimeout(hide)
      requestAnimationFrame(drag)
    }
    const onMove = (e: PointerEvent) => {
      if (grab?.id === e.pointerId) grab.y = e.clientY
    }
    function end() {
      if (!grab) return
      grab = null
      delete handle?.dataset.held
      follow()
      show()
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    handle.addEventListener('pointerdown', onDown)
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
    return () => {
      clearTimeout(hide)
      grab = null
      document.removeEventListener('scroll', onScroll, true)
      handle.removeEventListener('pointerdown', onDown)
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
    }
  }, [])
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="fast-scroll"
      title="Hold and drag to scroll quickly"
      // before: a wider place to press than the half circle itself.
      className="pointer-events-none fixed top-0 z-20 flex h-14 w-7 cursor-grab touch-none items-center justify-center rounded-l-full border-2 border-r-0 border-outline bg-surface-raised pl-1 text-foreground opacity-0 transition-opacity duration-200 select-none before:absolute before:-inset-y-1 before:right-0 before:-left-4 data-held:cursor-grabbing data-held:bg-primary data-held:text-primary-foreground data-held:opacity-100 data-on:pointer-events-auto data-on:opacity-100"
    >
      <ChevronsUpDown className="size-4" />
    </div>
  )
}
