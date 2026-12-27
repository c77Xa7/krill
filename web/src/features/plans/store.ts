import { useSyncExternalStore } from 'react'

import type { BatchOp, Target } from '@/features/plans/api'

/** Which plan dialog is open. In memory, one at a time; any page can open one. */
export type PlanDialog =
  | { kind: 'batch'; target: Target; label: string; ops?: BatchOp[] }
  | { kind: 'organise'; target: Target; label: string }
  | { kind: 'art'; target: Target; label: string }
  | { kind: 'convert'; target: Target; label: string }
  | { kind: 'delete'; target: Target; label: string }
  /** Several albums: the same form, to make one album of them. */
  | { kind: 'album'; albumIds: number[]; label: string }
  | { kind: 'renumber'; albumId: number; label: string }
  | { kind: 'review'; planId: number }
  | null

let current: PlanDialog = null
const listeners = new Set<() => void>()

export const planDialog = {
  get: () => current,
  open(d: PlanDialog) {
    current = d
    listeners.forEach((l) => l())
  },
  close: () => planDialog.open(null),
  use: () =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      () => current,
      () => null,
    ),
}
