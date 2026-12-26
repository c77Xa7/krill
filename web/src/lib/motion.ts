import { createStoredValue } from './store'

/** Settings › Appearance › Animations. `system` follows the OS's reduce-motion setting. */
export type Motion = 'system' | 'on' | 'off'

// Kept per device: whether a machine shows animations is a property of that machine (Windows
// Server turns "Show animations in Windows" off by default, which browsers report as reduced motion).
export const motionStore = createStoredValue<Motion>('krill.motion', 'system')

const parse = (v: unknown): Motion => (v === 'on' || v === 'off' ? v : 'system')

/** `<html data-motion>`: index.css stops all motion for `off`, and for `system` under
 * prefers-reduced-motion; `on` keeps it either way. */
export function applyMotion(m: Motion = motionStore.get()) {
  document.documentElement.dataset.motion = parse(m)
}

/** Whether motion is off now, for animations made in code: the stylesheet only stops its own. */
export function motionOff(): boolean {
  const m = parse(document.documentElement.dataset.motion)
  return m === 'off' || (m === 'system' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

export function startMotion() {
  applyMotion()
  motionStore.subscribe(() => applyMotion())
}
