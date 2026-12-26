import { createStoredValue } from '@/lib/store'

const FIELD =
  'input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=date], [type=color], [readonly]), textarea'
/** Fields that stay where they are: what they find or belong to is around them. */
const IN_PLACE = '[type=search], [cmdk-input], [data-in-place]'
const KEYBOARD = 120 // px: a window that much shorter has the on-screen keyboard open
const PAD = 12 // px, kept between a field and the keyboard
const SETTLED = 100 // ms without a new height: the keyboard has stopped moving
const NO_KEYBOARD = 450 // ms after which the bar shows without one
const lastKeyboard = createStoredValue<number | null>('krill.keyboardHeight', null)

/** Touch screens: a field that the on-screen keyboard would cover, or that is in a sheet, moves into
 * a bar docked to the top of the keyboard while it is typed in: its name, the field and Done, with
 * its suggestions in a row above. It is the field itself, drawn in the browser's top layer, so its
 * suggestions, checks and Enter work as ever. The page behind stays as it is and can be used: a tap
 * on another field moves the bar to that one. Fields in the top half of a page, and searches, stay
 * where they are.
 *
 * Nothing is seen to move: a picture of the field holds its place until the keyboard has stopped,
 * the sheet behind keeps its place and size until it has gone again, and the bar fades in once,
 * where it stays.
 *
 * Chrome and the Android app shrink the page for the keyboard; where it only covers the page,
 * `--keyboard` is the height covered and the sheets sit on top of it (index.css). */
export function startKeyboard() {
  const vv = window.visualViewport
  if (!vv || !window.matchMedia('(pointer: coarse)').matches) return

  let width = vv.width
  let tall = vv.height // the window's height with no keyboard
  let keyboard = lastKeyboard.get() ?? Math.round(tall * 0.42) // its height, a guess until seen
  let up: Lifted | null = null
  let thaw: (() => void) | null = null // lets the sheet behind follow the window again
  let seen = false // the keyboard has been open since the field was lifted
  let moving: ReturnType<typeof setTimeout> | undefined
  let closed = -Infinity // when a tap outside the sheet closed it
  let tapped: { field: Element | null; at: number } = { field: null, at: 0 }

  const isOpen = () => tall - vv.height > KEYBOARD
  // While the keyboard slides, a phone reports heights on the way: the bar waits where it will end.
  const bottom = () => vv.offsetTop + (isOpen() && !moving ? vv.height : Math.min(vv.height, tall - keyboard))
  const field = () => {
    const el = document.activeElement
    return el instanceof HTMLElement && el.matches(FIELD) ? el : null
  }
  const drop = () => {
    up?.putBack()
    up = null
  }
  const release = () => {
    thaw?.()
    thaw = null
  }

  /** Lift the field being typed in, if it needs it; `again` when the one before it was lifted. */
  const consider = (again = false) => {
    const el = field()
    if (!el || up?.field === el) return up?.place(bottom())
    const next = !!up
    drop()
    const touched = tapped.field === el && performance.now() - tapped.at < 1000
    if (!isOpen() && !touched) return // focused by the page: only if the keyboard then opens
    const covered = el.getBoundingClientRect().bottom + PAD > bottom()
    const sheet = el.closest<HTMLElement>('[role=dialog]')
    if (!el.matches(IN_PLACE) && 'showPopover' in el && (covered || again || (touched && sheet))) {
      if (sheet && !thaw) thaw = freeze(sheet)
      const bar = lift(el, drop, next)
      up = bar
      seen = isOpen()
      bar.place(bottom())
      if (isOpen() && !moving) bar.show()
      else setTimeout(bar.show, NO_KEYBOARD)
      // No on-screen keyboard came (one is plugged in): back to its place.
      setTimeout(() => {
        if (isOpen()) return
        drop()
        release()
      }, 900)
    } else if (sheet) {
      release()
      el.scrollIntoView({ block: 'center' })
    }
  }

  vv.addEventListener('resize', () => {
    const zoomed = vv.scale > 1.01
    const covered = zoomed ? 0 : window.innerHeight - vv.height - vv.offsetTop
    document.documentElement.style.setProperty('--keyboard', `${Math.max(0, Math.round(covered))}px`)
    if (zoomed) return
    if (vv.width !== width) {
      width = vv.width // turned round: every height is new
      tall = vv.height
      release()
      return drop()
    }
    tall = Math.max(tall, vv.height)
    clearTimeout(moving)
    moving = setTimeout(() => {
      moving = undefined
      if (!isOpen()) return up ? undefined : release()
      keyboard = tall - vv.height
      lastKeyboard.set(keyboard)
      up?.place(bottom())
      up?.show()
    }, SETTLED)
    if (isOpen()) {
      seen = true
      consider()
    } else if (seen) drop() // closing; before it was open, only the first steps of it opening
  })
  window.addEventListener(
    'pointerdown',
    (e) => {
      const at = e.target as Element
      if (up && !up.box.contains(at)) {
        const onBar = up.bar.contains(at)
        const sheet = up.field.closest('[role=dialog]')
        if (onBar || (sheet && !sheet.contains(at))) {
          // Neither the page under the bar nor the sheet, which a tap outside closes, hears of it.
          e.preventDefault()
          e.stopPropagation()
          if (!onBar) {
            up.field.blur()
            closed = performance.now()
          }
        }
      }
      if (e.pointerType !== 'touch') return
      tapped = { field: at.closest('label')?.control ?? at.closest(FIELD), at: performance.now() }
    },
    true,
  )
  // The same tap's click would close the sheet, or press what is under it.
  window.addEventListener(
    'click',
    (e) => {
      if (performance.now() - closed > 600) return
      closed = -Infinity
      e.preventDefault()
      e.stopPropagation()
    },
    true,
  )
  document.addEventListener('focusin', () => {
    const again = !!up
    // After the tap is over, so the field is not moved from under the finger half way through it.
    requestAnimationFrame(() => consider(again))
  })
  document.addEventListener('focusout', (e) => {
    // From one field to the next, `consider` moves on; anything else puts the field back.
    if (up && !(e.relatedTarget instanceof Element && e.relatedTarget.matches(FIELD))) drop()
  })
}

type Lifted = {
  field: HTMLElement
  box: HTMLElement
  bar: HTMLElement
  place: (bottom: number) => void
  /** Fades it in; until then the page looks as it did. */
  show: () => void
  putBack: () => void
}

/** Keeps a sheet at its place and size while the keyboard changes the window's height, which would
 * make it jump up and shrink behind the bar. Returns what undoes it. */
function freeze(sheet: HTMLElement): () => void {
  const outer = sheet.closest<HTMLElement>('[data-radix-popper-content-wrapper]') ?? sheet
  const set: [HTMLElement, string, string][] = [
    [outer, 'top', getComputedStyle(outer).top],
    [outer, 'bottom', 'auto'],
    [sheet, 'height', getComputedStyle(sheet).height],
    [sheet, 'max-height', 'none'],
  ]
  const before = set.map(([el, name]) => [el, name, el.style.getPropertyValue(name)] as const)
  for (const [el, name, value] of set) el.style.setProperty(name, value, 'important')
  return () => before.forEach(([el, name, value]) => el.style.setProperty(name, value))
}

function labelOf(el: HTMLElement): string {
  const own = el.getAttribute('aria-label')
  const label = (el as HTMLInputElement).labels?.[0]?.innerText.trim().split('\n')[0]
  return own || label || el.getAttribute('placeholder') || ''
}

/** Moves the field (with its suggestions: the nearest `data-lift`) into the bar. A box of its size
 * keeps its place, so nothing around it moves. `next`: from another field's bar, without fading in
 * again. */
function lift(field: HTMLElement, gone: () => void, next: boolean): Lifted {
  const box = field.closest<HTMLElement>('[data-lift]') ?? field
  const { offsetWidth: w, offsetHeight: h } = box
  const ghost = document.createElement('div')
  ghost.className = 'type-ghost'
  ghost.inert = true
  Object.assign(ghost.style, { width: `${w}px`, height: `${h}px`, margin: getComputedStyle(box).margin })
  const look = box.cloneNode(true) as HTMLElement
  Object.assign(look.style, { width: '100%', height: '100%', margin: '0' })
  for (const el of [look, ...look.querySelectorAll('[id]')]) el.removeAttribute('id')
  if (look instanceof HTMLTextAreaElement) look.value = (box as HTMLTextAreaElement).value // not cloned
  ghost.append(look)

  const bar = document.createElement('div')
  bar.className = next ? 'type-bar next' : 'type-bar'
  const name = document.createElement('span')
  name.setAttribute('aria-hidden', 'true') // the field has it
  name.textContent = labelOf(field)
  const done = document.createElement('button')
  done.type = 'button'
  done.textContent = 'Done'
  done.addEventListener('click', () => field.blur())
  bar.append(name, done)
  bar.popover = box.popover = 'manual'
  document.body.append(bar)
  box.before(ghost)
  box.dataset.lifted = next ? 'next' : ''
  bar.dataset.wait = box.dataset.wait = ''
  bar.showPopover()
  box.showPopover()
  field.focus({ preventScroll: true })
  // A field taken off the page while it is typed in says nothing.
  const watch = setInterval(() => !field.isConnected && gone(), 250)
  const head = name.textContent ? 24 : 0 // the name's line
  box.style.setProperty('--bar-head', `${head}px`)
  return {
    field,
    box,
    bar,
    place(bottom) {
      const height = Math.max(40, Math.min(h, bottom / 2))
      bar.style.height = `${head + height + 20}px`
      bar.style.top = `${bottom - head - height - 20}px`
      box.style.top = `${bottom - height - 10}px`
      box.style.height = `${height}px`
    },
    show() {
      delete bar.dataset.wait
      delete box.dataset.wait
      ghost.replaceChildren()
      ghost.dataset.empty = ''
    },
    putBack() {
      clearInterval(watch)
      delete box.dataset.wait
      delete box.dataset.lifted
      box.removeAttribute('popover')
      box.style.top = box.style.height = ''
      box.style.removeProperty('--bar-head')
      ghost.remove()
      bar.remove()
    },
  }
}
