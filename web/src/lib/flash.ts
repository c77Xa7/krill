import { motionOff } from '@/lib/motion'

/** A short press flash on a tapped or clicked row or picture (which gives more: `scale`), so it is
 * plain which one was chosen. Web Animations, so it runs even when the tap was too quick for
 * :active (Android). It starts pressed, so it never holds up what the tap opens. */
export function flash(el: HTMLElement, scale = 0.98) {
  if (motionOff()) return
  el.animate?.(
    [
      // scale, not transform: a virtual list's row is placed by a transform of its own, and
      // animating that one sent the row to the top of the table and back.
      { scale: String(scale), filter: 'brightness(1.25)' },
      { scale: '1', filter: 'none' },
    ],
    { duration: 260, easing: 'cubic-bezier(0.33, 1, 0.68, 1)' },
  )
}
