import { XIcon } from 'lucide-react'
import { useRef, type PointerEvent } from 'react'

import { closeTop } from '@/lib/back'
import { useMenuSheets, usePhoneSheets } from '@/lib/phone'
import { cn } from '@/lib/utils'

const FULL = 'calc(100dvh - var(--safe-top) - var(--keyboard, 0px))'
const SNAP = 60 // px past a resting height before letting go moves the sheet on
const SETTLE = 250 // ms

/** What letting go does: a sheet rests at its own height or full, and closes from below it. */
export function settle(height: number, own: number, full: number, from: 'own' | 'full') {
  if (height < own - SNAP) return 'close'
  return height > (from === 'full' ? full - SNAP : own + SNAP) ? 'full' : 'own'
}

/** The bar at the top of a bottom sheet: dragged up it makes the sheet full height, dragged down it
 * puts it back, then closes it. The sheet is the nearest element with a data-state (Radix's
 * content). Buttons and keys do the same job, so it is hidden from screen readers. */
export function SheetGrip({ onClose = closeTop, className }: { onClose?: () => void; className?: string }) {
  const own = useRef(0) // the sheet's height before any drag

  function start(e: PointerEvent<HTMLDivElement>) {
    const grip = e.currentTarget
    const sheet = grip.closest<HTMLElement>('[data-state]')
    if (!sheet || e.button !== 0) return
    grip.setPointerCapture(e.pointerId)
    const from = sheet.dataset.full === undefined ? 'own' : 'full'
    const y = e.clientY
    const begin = sheet.offsetHeight
    if (from === 'own') own.current = begin
    let height = begin
    const put = (h: number) => {
      height = h
      sheet.style.maxHeight = FULL
      sheet.style.height = `min(${Math.max(h, own.current)}px, ${FULL})`
      sheet.style.translate = `0 ${Math.max(0, own.current - h)}px`
    }
    sheet.style.transition = 'none'
    const move = (ev: globalThis.PointerEvent) => put(begin + y - ev.clientY)
    const end = () => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', end)
      grip.removeEventListener('pointercancel', end)
      const to = settle(height, own.current, from === 'full' ? begin : window.innerHeight, from)
      if (to === 'close') {
        onClose()
        // A dialog may refuse to close: then it goes back up.
        setTimeout(() => sheet.dataset.state === 'open' && rest('own'), 50)
      } else rest(to)
    }
    const rest = (to: 'own' | 'full') => {
      sheet.style.transition = `height ${SETTLE}ms ease-out, translate ${SETTLE}ms ease-out`
      put(to === 'full' ? window.innerHeight : own.current)
      if (to === 'full') sheet.dataset.full = ''
      else {
        delete sheet.dataset.full
        // Its own height again, so it follows its content.
        setTimeout(() => {
          if (sheet.dataset.full === undefined) sheet.style.height = sheet.style.maxHeight = ''
        }, SETTLE)
      }
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', end)
    grip.addEventListener('pointercancel', end)
  }

  return (
    <div
      aria-hidden="true"
      data-sheet-grip=""
      onPointerDown={start}
      className={cn('flex h-7 w-full shrink-0 cursor-grab touch-none items-center justify-center', className)}
    >
      <span className="h-1 w-10 rounded-full bg-outline" />
    </div>
  )
}

/** The top of a popover or menu while it is a bottom sheet: the grip and a plain ×. */
export function PopoverTop({ onClose = closeTop, menu = false }: { onClose?: () => void; menu?: boolean }) {
  const popoverSheets = usePhoneSheets()
  const menuSheets = useMenuSheets()
  if (!(menu ? menuSheets : popoverSheets)) return null
  return (
    <div data-sheet-top="" className="sticky top-0 z-10 flex shrink-0 bg-popover">
      <SheetGrip onClose={onClose} className="h-10" />
      <button
        type="button"
        aria-label="Close"
        // In a menu only menu items may be there; the arrow keys skip it, and Escape closes too.
        {...(menu && { role: 'menuitem', tabIndex: -1 })}
        onClick={onClose}
        className="absolute top-0 right-0 flex size-10 items-center justify-center rounded-full text-muted-foreground"
      >
        <XIcon className="size-4" aria-hidden="true" />
      </button>
    </div>
  )
}
