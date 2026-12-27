import { LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { toast as sonner, type Action, type ExternalToast } from 'sonner'

import { isPhoneLayout } from '@/lib/phone'
import { isNative } from '@/lib/platform'
import { createMemoryValue, createStoredValue } from '@/lib/store'

/** One toast at a time: the rest wait their turn, and the one on screen carries how many wait in
 * a circle at its corner. A finished message is shown before a running job's progress, which
 * comes back after it, so a long job never hides an error.
 *
 * With Settings › Appearance › Notifications on Bubble, a job is a small circle instead
 * (components/ui/toast-bubble.tsx) with a queue of its own: a tap opens it as its toast, and
 * swiping that away makes it the circle again. One that ends in an error or a warning opens by
 * itself. Messages stay toasts, as there is nothing to count and they have to be read. */
type Kind = 'success' | 'error' | 'warning' | 'info' | 'message' | 'loading'
type Id = string | number
export type Progress = { done: number; total: number }
export type ToastOptions = ExternalToast & {
  /** How far a running job has got, for its bubble. */
  progress?: Progress | null
}
interface Entry {
  id: Id
  kind: Kind
  message: ReactNode
  opts: ToastOptions
  /** It started as a running job. */
  job: boolean
}

export type ToastStyle = 'toast' | 'bubble'
/** Kept per device: a phone and a desktop have different room for them. The Android app starts with the
 * bubble. */
export const toastStyle = createStoredValue<ToastStyle>('krill.toastStyle', isNative() ? 'bubble' : 'toast')

export type Bubble = { message: ReactNode; done: boolean; progress: Progress | null; open: () => void }
/** The job on screen as a bubble. */
export const bubble = createMemoryValue<Bubble | null>(null)

const newLane = () => ({
  waiting: createMemoryValue(0),
  /** The entry on screen, under the key this showing goes by (sonner's id for it). */
  shown: null as { id: Id; key: string } | null,
})
type Lane = ReturnType<typeof newLane>
const toasts = newLane()
const bubbles = newLane()

let queue: Entry[] = []
let made = 0
/** The job whose bubble is opened as its toast. */
let opened: Id | null = null
/** Running jobs swiped away: only their outcome is shown. */
const hidden = new Set<Id>()
let bubbleTimer: ReturnType<typeof setTimeout> | undefined

const laneOf = (e: Entry) => (e.job && toastStyle.get() === 'bubble' ? bubbles : toasts)
const isBubble = (e: Entry) =>
  laneOf(e) === bubbles && opened !== e.id && (e.kind === 'loading' || e.kind === 'success')
const newKey = () => `toast-${++made}`

export function Waiting({ lane }: { lane: 'toasts' | 'bubbles' }) {
  const n = (lane === 'toasts' ? toasts : bubbles).waiting.use()
  if (!n) return null
  return (
    <span className="absolute -top-2.5 -right-2.5 flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-outline bg-primary px-1 font-mono text-[11px] font-bold text-primary-foreground">
      <span className="sr-only">, </span>
      {n}
      <span className="sr-only"> more waiting</span>
    </span>
  )
}

/** Draws an entry in the form it should have now; `lane.shown` is already this entry. */
function render(e: Entry, lane: Lane) {
  const key = lane.shown?.key ?? newKey()
  if (lane === bubbles) clearTimeout(bubbleTimer)
  if (isBubble(e)) {
    bubble.set({
      message: e.message,
      done: e.kind === 'success',
      progress: e.opts.progress ?? null,
      open() {
        opened = e.id
        redraw(lane)
      },
    })
    if (e.kind === 'success') bubbleTimer = setTimeout(() => closed(key), e.opts.duration ?? 4000)
    return
  }
  if (lane === bubbles) bubble.set(null)
  const opts = e.opts
  const running = e.kind === 'loading'
  const done = () => closed(key)
  const action = opts.action as Action | undefined
  // sonner's own loading toasts cannot be swiped away, so a running job is a message with a spinner.
  sonner[running ? 'message' : e.kind](
    <>
      {e.message}
      <Waiting lane={lane === bubbles ? 'bubbles' : 'toasts'} />
    </>,
    {
      // An update keeps what it does not name, so the last state's parts are cleared.
      description: undefined,
      ...opts,
      icon: running ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : opts.icon,
      closeButton: running,
      // Where its bubble is: along the top of a phone's screen.
      position: lane === bubbles && isPhoneLayout() ? 'top-left' : opts.position,
      id: key,
      onAutoClose: done,
      onDismiss: done,
      // Pressing the action closes the toast, which sonner reports to nobody.
      action: action && {
        ...action,
        onClick: (ev) => {
          done()
          action.onClick(ev)
        },
      },
    },
  )
}

/** The same entry in its other form (bubble or toast). */
function redraw(lane: Lane) {
  const e = queue.find((q) => q.id === lane.shown?.id)
  if (!e || !lane.shown) return
  const before = lane.shown.key
  lane.shown = { id: e.id, key: newKey() }
  sonner.dismiss(before)
  render(e, lane)
}

/** A toast was swiped away, or its time is up. */
function closed(key: string) {
  const lane = [toasts, bubbles].find((l) => l.shown?.key === key)
  if (!lane?.shown) return
  const { id } = lane.shown
  const running = queue.find((e) => e.id === id)?.kind === 'loading'
  if (opened === id) opened = null
  if (running && lane === bubbles) return redraw(lane)
  if (running) hidden.add(id)
  else queue = queue.filter((e) => e.id !== id)
  lane.shown = null
  if (lane === bubbles) bubble.set(null)
  sync(lane)
}

function sync(lane: Lane, changed?: Id) {
  const mine = queue.filter((e) => laneOf(e) === lane && !hidden.has(e.id))
  const now = mine.find((e) => e.id === lane.shown?.id)
  const next =
    now && now.kind !== 'loading' ? now : (mine.find((e) => e.kind !== 'loading') ?? now ?? mine[0])
  lane.waiting.set(Math.max(0, mine.length - 1))
  if (!next) return
  if (lane.shown && next.id === lane.shown.id) {
    if (changed === next.id) render(next, lane)
    return
  }
  const before = lane.shown
  lane.shown = { id: next.id, key: newKey() }
  if (before) sonner.dismiss(before.key)
  render(next, lane)
}

function add(kind: Kind, message: ReactNode, opts: ToastOptions = {}): Id {
  const id = opts.id ?? `t${++made}`
  const old = queue.find((e) => e.id === id)
  const entry = { id, kind, message, opts, job: old?.job ?? kind === 'loading' }
  queue = old ? queue.map((e) => (e.id === id ? entry : e)) : [...queue, entry]
  if (kind !== 'loading') hidden.delete(id)
  sync(laneOf(entry), id)
  return id
}

// Another style: what is on screen moves to its new place.
toastStyle.subscribe(() => {
  for (const lane of [toasts, bubbles]) {
    const key = lane.shown?.key
    lane.shown = null
    if (key) sonner.dismiss(key)
  }
  clearTimeout(bubbleTimer)
  bubble.set(null)
  hidden.clear()
  sync(toasts)
  sync(bubbles)
})

const of = (kind: Kind) => (message: ReactNode, opts?: ToastOptions) => add(kind, message, opts)

/** Every toast in the app; the same calls as sonner's own. */
export const toast = Object.assign(of('message'), {
  success: of('success'),
  error: of('error'),
  warning: of('warning'),
  info: of('info'),
  message: of('message'),
  loading: of('loading'),
})
