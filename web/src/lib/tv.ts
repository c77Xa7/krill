/** The page's width on a TV, which would be 960: too little for the wide layout (PROJECT.md decision 211). */
const WIDTH = 1280
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex="0"], tbody tr'
/** Lists that move through their own items. */
const OWN_KEYS = '[role=menu], [role=listbox], [cmdk-root]'
const PLAYER = 'footer[aria-label=Player]'
/** px: the next row of a list comes before a nearer control outside it. */
const LEAVING = 200
/** px: what is not straight ahead comes after what is. */
const ASIDE = 100

type Way = 'up' | 'down' | 'left' | 'right'

const shown = (el: HTMLElement) =>
  !el.matches(':disabled, [tabindex="-1"]:not(tr)') &&
  !el.closest('[inert], [aria-hidden=true]') &&
  el.checkVisibility({ visibilityProperty: true })

function scroller(el: Element): Element | null {
  for (let p = el.parentElement; p; p = p.parentElement)
    if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p
  return null
}

/** Whether any of it can be seen in the list it is in. */
function inView(r: DOMRect, list: Element | null): boolean {
  const l = list?.getBoundingClientRect()
  return !l || (r.bottom > l.top && r.top < l.bottom && r.right > l.left && r.left < l.right)
}

/** The control to go to from `from`: the nearest one that way, those straight ahead first. */
export function nextControl(from: HTMLElement, way: Way): HTMLElement | null {
  const a = from.getBoundingClientRect()
  const list = scroller(from)
  const row = from.closest('tr')
  let best: HTMLElement | null = null
  let least = Infinity
  for (const el of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (el === from || !shown(el)) continue
    const b = el.getBoundingClientRect()
    const [ahead, aside] =
      way === 'up' || way === 'down'
        ? [way === 'down' ? b.top - a.bottom : a.top - b.bottom, Math.max(b.left - a.right, a.left - b.right)]
        : [
            way === 'right' ? b.left - a.right : a.left - b.right,
            Math.max(b.top - a.bottom, a.top - b.bottom),
          ]
    // Into a track's own controls, and back out to the track.
    const within = (way === 'right' && from === row && row.contains(el)) || (way === 'left' && el === row)
    if (!within && ahead < -4) continue
    let far = within ? (el === row ? LEAVING : b.left - a.left - a.width) : Math.max(0, ahead)
    if (aside > 0) far += ASIDE + 2 * aside
    const its = scroller(el)
    if (its !== list) {
      if (!inView(b, its)) continue
      far += LEAVING
    }
    if (far < least) [best, least] = [el, far]
  }
  return best
}

/** The Android app on a TV, used with a remote: the arrows move between the page's controls and OK presses
 * one. Past the edge of the screen they lead to the player. The web view's own way of doing this
 * passes over lists that scroll. */
export function startTv() {
  document.documentElement.dataset.tv = ''
  document.querySelector('meta[name=viewport]')?.setAttribute('content', `width=${WIDTH}`)
  document.addEventListener(
    'keydown',
    (e) => {
      const at = e.target as HTMLElement
      if (e.key === 'Enter' && at.matches('[type=checkbox], [type=radio]')) {
        e.preventDefault()
        return at.click()
      }
      if (e.key === 'Enter' && at.matches('tr')) {
        // OK plays the track, as a double click does.
        e.preventDefault()
        e.stopPropagation()
        return void at.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      }
      if (!/^Arrow/.test(e.key) || at.closest(OWN_KEYS)) return
      const way = e.key.slice(5).toLowerCase() as Way
      // Left and right change a slider, and move through text.
      const text = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
      if (
        (way === 'left' || way === 'right') &&
        text &&
        at.value &&
        !at.matches('[type=checkbox], [type=radio]')
      )
        return
      const first = (what: string) => [...document.querySelectorAll<HTMLElement>(what)].find(shown)
      const to =
        at === document.body
          ? (first('nav a[aria-current=page]') ?? first(FOCUSABLE))
          : (nextControl(at, way) ??
            (at.closest(`${PLAYER}, [role=dialog]`) ? undefined : first(`${PLAYER} button`)))
      if (!to) return
      e.preventDefault()
      e.stopPropagation()
      if (to.matches('tr:not([tabindex])')) to.tabIndex = -1 // not every table's rows take the focus
      to.focus({ preventScroll: true })
      to.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    },
    true,
  )
}
