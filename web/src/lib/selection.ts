import { useSyncExternalStore } from 'react'

/** What the context panel's Info tab shows. In memory: per window, not saved. */
export type Focus = { kind: 'track' | 'album'; id: number } | null

let current: Focus = null
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const focus = {
  get: () => current,
  set(next: Focus) {
    if (next?.kind === current?.kind && next?.id === current?.id) return
    current = next
    listeners.forEach((l) => l())
  },
  use: () =>
    useSyncExternalStore(
      subscribe,
      () => current,
      () => null,
    ),
}

/** The focused track's id, or null when nothing or an album is focused. */
export const focusedTrack = {
  get: () => (current?.kind === 'track' ? current.id : null),
  set: (id: number | null) => focus.set(id == null ? null : { kind: 'track', id }),
  use: () =>
    useSyncExternalStore(
      subscribe,
      () => (current?.kind === 'track' ? current.id : null),
      () => null,
    ),
}
