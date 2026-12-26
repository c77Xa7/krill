import { useLayoutEffect, type RefObject } from 'react'

/** Keeps the element's height in a CSS variable on <html> (`--name`), for the phone's sticky rows
 * to sit under each other. The variable goes when the element unmounts. */
export function useHeightVar(ref: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = ref.current
    const root = document.documentElement.style
    if (!el) return
    const set = () => root.setProperty(name, `${el.offsetHeight}px`)
    set()
    if (typeof ResizeObserver === 'undefined') return () => root.removeProperty(name)
    const ro = new ResizeObserver(set)
    // With its padding: on Android the room for the gesture bar comes after the first layout.
    ro.observe(el, { box: 'border-box' })
    return () => {
      ro.disconnect()
      root.removeProperty(name)
    }
  }, [ref, name])
}
