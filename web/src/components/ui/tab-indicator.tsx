import { useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

type Box = { x: number; y: number; w: number; h: number }

const SELECTED = '[aria-selected="true"], [aria-checked="true"]'

/**
 * A highlight that slides to the selected tab or radio of its parent (animate-ui's tabs
 * indicator). Put it first inside a `relative` tablist or radiogroup whose items are `relative`,
 * and give the items no selected background of their own. It follows aria-selected/aria-checked,
 * so the owner needs no extra state. `selector` picks another element to follow (the phone nav's
 * icon pill). Reduced motion: it jumps (index.css sets transitions to 0ms).
 */
export function TabIndicator({ className, selector = SELECTED }: { className?: string; selector?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  // Off for the first placement, so the highlight does not slide in on load.
  const [glide, setGlide] = useState(false)

  useLayoutEffect(() => {
    const list = ref.current?.parentElement
    if (!list) return
    const measure = () => {
      const tab = list.querySelector<HTMLElement>(selector)
      setBox(tab ? { x: tab.offsetLeft, y: tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight } : null)
    }
    measure()
    const frame = requestAnimationFrame(() => setGlide(true))
    const resize = new ResizeObserver(measure)
    for (const el of [list, ...list.children]) resize.observe(el, { box: 'border-box' })
    const select = new MutationObserver(measure)
    select.observe(list, {
      subtree: true,
      attributeFilter: ['aria-selected', 'aria-checked', 'aria-current'],
    })
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      select.disconnect()
    }
  }, [selector])

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute top-0 left-0',
        glide && 'transition-[translate,width,height] duration-200 ease-out',
        !box && 'hidden',
        className,
      )}
      style={box ? { translate: `${box.x}px ${box.y}px`, width: box.w, height: box.h } : undefined}
    />
  )
}
