import { useRef, type DragEvent, type MouseEvent, type PointerEvent } from 'react'

const HOLD_MS = 650 // long enough not to select by accident; Android's own long press is at 500 ms
const SLOP = 10 // px a finger may drift

/** Touch and hold: `bind(onHold)` gives the handlers for an element, a link or row say. The mouse
 * is left alone, so a right-click still opens the menu; for a finger the hold replaces it, and
 * the tap that ends a hold does not open the item. */
export function useHold() {
  const s = useRef({ timer: 0, x: 0, y: 0, touch: false, held: false })
  const cancel = () => window.clearTimeout(s.current.timer)
  return (onHold: () => void) => {
    const fire = () => {
      cancel()
      if (s.current.held) return
      s.current.held = true
      onHold()
    }
    return {
      onPointerDown(e: PointerEvent) {
        cancel()
        s.current = {
          timer: 0,
          x: e.clientX,
          y: e.clientY,
          touch: e.pointerType !== 'mouse',
          held: false,
        }
        if (!s.current.touch) return
        e.preventDefault() // Radix's own long press would open the menu
        s.current.timer = window.setTimeout(fire, HOLD_MS)
      },
      onPointerMove(e: PointerEvent) {
        if (Math.hypot(e.clientX - s.current.x, e.clientY - s.current.y) > SLOP) cancel()
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onContextMenu(e: MouseEvent) {
        // Android's own long press comes first: no menu, and the timer above still decides.
        if (s.current.touch) e.preventDefault()
      },
      onDragStart(e: DragEvent) {
        if (s.current.touch) e.preventDefault()
      },
      onClickCapture(e: MouseEvent) {
        if (!s.current.held) return
        s.current.held = false
        e.preventDefault()
        e.stopPropagation()
      },
    }
  }
}
