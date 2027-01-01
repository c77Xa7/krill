import { useLayoutEffect, useRef } from 'react'

import { boxOf, place, slideTo } from '@/lib/slide'
import { cn } from '@/lib/utils'

const SELECTED = '[aria-selected="true"], [aria-checked="true"]'

/**
 * A highlight that stretches to the selected tab or radio of its parent and bounces as it lands
 * (lib/slide.ts). Put it first inside a `relative` tablist or radiogroup whose items are `relative`,
 * and give the items no selected background of their own. It follows aria-selected/aria-checked,
 * so the owner needs no extra state. `selector` picks another element to follow (the phone nav's
 * icon circle). Animations off: it jumps.
 */
export function TabIndicator({ className, selector = SELECTED }: { className?: string; selector?: string }) {
  const ref = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const el = ref.current
    const list = el?.parentElement
    if (!el || !list) return
    let on: HTMLElement | null = null
    const measure = () => {
      const tab = list.querySelector<HTMLElement>(selector)
      // From where it is now, which may be halfway to another.
      const from = on && tab && tab !== on ? boxOf(el) : null
      const moved = tab !== on
      on = tab
      el.style.display = tab ? '' : 'none'
      if (!tab) return
      if (moved) slideTo(el, from, boxOf(tab))
      else place(el, boxOf(tab))
    }
    measure()
    const resize = new ResizeObserver(measure)
    for (const item of [list, ...list.children]) if (item !== el) resize.observe(item, { box: 'border-box' })
    const select = new MutationObserver(measure)
    select.observe(list, {
      subtree: true,
      attributeFilter: ['aria-selected', 'aria-checked', 'aria-current'],
    })
    return () => {
      resize.disconnect()
      select.disconnect()
    }
  }, [selector])

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn('pointer-events-none absolute top-0 left-0', className)}
    />
  )
}
