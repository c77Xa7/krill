import { player } from '@/features/player'
import { stop as stopRadio } from '@/features/radio/radio-player'
import { KrillPlayer, isNative } from '@/lib/platform'
import { createStoredValue } from '@/lib/store'

/** The sleep timer: when to pause, in ms since 1970. Each browser tab has its own; the Android app's
 * outlives this page, as the phone's player does the pausing (the page sleeps with the screen off). */
export const sleepAt = createStoredValue<number | null>(
  'krill.sleepAt',
  null,
  isNative() ? localStorage : sessionStorage,
)

let timer: ReturnType<typeof setTimeout> | undefined

function arm() {
  clearTimeout(timer)
  const at = sleepAt.get()
  if (at !== null) timer = setTimeout(fire, Math.max(0, at - Date.now()))
}

function fire() {
  const at = sleepAt.get()
  sleepAt.set(null)
  // After a reload: this one ran out while the page was away.
  if (at === null || Date.now() - at > 60_000) return
  if (isNative()) return // the phone's player has paused, a station too
  stopRadio()
  player.pause()
}

/** Pause in so many minutes, when this track ends, or not at all. */
export function setSleep(when: number | 'track' | null) {
  sleepAt.set(typeof when === 'number' ? Date.now() + when * 60_000 : null)
  player.setStopAfter(when === 'track')
  if (isNative()) void KrillPlayer.setSleep({ at: sleepAt.get() })
  arm()
}

arm()
// Android may have ended the app with its timer in the meantime.
if (isNative() && sleepAt.get() !== null) void KrillPlayer.setSleep({ at: sleepAt.get() })
