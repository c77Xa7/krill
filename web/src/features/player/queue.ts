/** The play queue (T6.2): a pure model, so the same rules run against any engine. */

export interface PlayableTrack {
  id: number
  title: string | null
  file_name: string
  artist: string | null
  album: string | null
  album_id: number | null
  duration: number | null
  has_art: boolean
  format: string
}

export interface QueueItem {
  key: string
  track: PlayableTrack
  /** Auto-DJ added it, not the user. */
  auto?: true
}

export type Repeat = 'off' | 'all' | 'one'

export interface QueueState {
  items: QueueItem[]
  /** Index of the current item, or -1 when the queue is empty. */
  index: number
  shuffle: boolean
  repeat: Repeat
  /** Keys in the order they had before shuffling, to restore it. */
  unshuffled: string[] | null
}

export const emptyQueue: QueueState = {
  items: [],
  index: -1,
  shuffle: false,
  repeat: 'off',
  unshuffled: null,
}

let counter = 0
export function newKey(): string {
  counter += 1
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

const wrap = (tracks: PlayableTrack[]): QueueItem[] => tracks.map((track) => ({ key: newKey(), track }))

/** Fisher-Yates with an injectable random source (tests pass a seeded one). */
export function shuffled<T>(list: T[], random: () => number = Math.random): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export const current = (q: QueueState): QueueItem | null => q.items[q.index] ?? null

/** Replace the queue and start at `start` (shuffling the rest after it when shuffle is on). */
export function setQueue(
  q: QueueState,
  tracks: PlayableTrack[],
  start = 0,
  random: () => number = Math.random,
): QueueState {
  const items = wrap(tracks)
  if (!items.length) return { ...q, items: [], index: -1, unshuffled: null }
  const first = Math.max(0, Math.min(start, items.length - 1))
  if (!q.shuffle) return { ...q, items, index: first, unshuffled: null }
  const head = items[first]
  const rest = shuffled(
    items.filter((_, i) => i !== first),
    random,
  )
  return { ...q, items: [head, ...rest], index: 0, unshuffled: items.map((i) => i.key) }
}

/** Add to the end. */
export function add(q: QueueState, tracks: PlayableTrack[], auto = false): QueueState {
  const items = auto ? wrap(tracks).map((i) => ({ ...i, auto: true as const })) : wrap(tracks)
  return {
    ...q,
    items: [...q.items, ...items],
    index: q.index < 0 && items.length ? 0 : q.index,
    unshuffled: q.unshuffled ? [...q.unshuffled, ...items.map((i) => i.key)] : null,
  }
}

/** Insert right after the current item. */
export function playNext(q: QueueState, tracks: PlayableTrack[]): QueueState {
  const items = wrap(tracks)
  const at = q.index + 1
  const curKey = current(q)?.key
  let unshuffled = q.unshuffled
  if (unshuffled && curKey) {
    const u = unshuffled.indexOf(curKey) + 1
    unshuffled = [...unshuffled.slice(0, u), ...items.map((i) => i.key), ...unshuffled.slice(u)]
  }
  return {
    ...q,
    items: [...q.items.slice(0, at), ...items, ...q.items.slice(at)],
    index: q.index < 0 && items.length ? 0 : q.index,
    unshuffled,
  }
}

/** Remove items. If the current one goes, the next one becomes current. */
export function remove(q: QueueState, keys: string[]): QueueState {
  const gone = new Set(keys)
  const items = q.items.filter((i) => !gone.has(i.key))
  const before = q.items.slice(0, q.index).filter((i) => gone.has(i.key)).length
  let index = q.index - before
  if (index >= items.length) index = items.length - 1
  return {
    ...q,
    items,
    index: items.length ? Math.max(0, index) : -1,
    unshuffled: q.unshuffled?.filter((k) => !gone.has(k)) ?? null,
  }
}

/** Without what Auto-DJ added after the current item: the user's own tracks go before it. */
export const withoutAuto = (q: QueueState): QueueState =>
  remove(
    q,
    q.items.filter((item, i) => item.auto && i > q.index).map((i) => i.key),
  )

/** Move one item to index `to` (in the final list). The current item stays current. */
export function move(q: QueueState, key: string, to: number): QueueState {
  const from = q.items.findIndex((i) => i.key === key)
  if (from < 0) return q
  const cur = current(q)?.key
  const items = [...q.items]
  const [it] = items.splice(from, 1)
  items.splice(Math.max(0, Math.min(to, items.length)), 0, it)
  return { ...q, items, index: cur ? items.findIndex((i) => i.key === cur) : q.index }
}

export function clear(q: QueueState): QueueState {
  return { ...q, items: [], index: -1, unshuffled: null }
}

export function jump(q: QueueState, key: string): QueueState {
  const index = q.items.findIndex((i) => i.key === key)
  return index < 0 ? q : { ...q, index }
}

/** The item after the current one when a track ends by itself (repeat-aware), or null. */
export function peekNext(q: QueueState): number | null {
  if (q.index < 0) return null
  if (q.repeat === 'one') return q.index
  if (q.index + 1 < q.items.length) return q.index + 1
  return q.repeat === 'all' && q.items.length ? 0 : null
}

/** Next by the user: repeat-one does not hold them on the same track. */
export function next(q: QueueState): QueueState | null {
  if (q.index + 1 < q.items.length) return { ...q, index: q.index + 1 }
  if (q.repeat !== 'off' && q.items.length) return { ...q, index: 0 }
  return null
}

/** Natural end of a track. */
export function advance(q: QueueState): QueueState | null {
  const n = peekNext(q)
  return n === null ? null : { ...q, index: n }
}

/** The next `n` items as they will play by themselves (repeat-aware), fewer at the end. */
export function upcoming(q: QueueState, n: number): QueueItem[] {
  const items: QueueItem[] = []
  for (let at = advance(q); at && items.length < n; at = advance(at)) items.push(at.items[at.index])
  return items
}

export function previous(q: QueueState): QueueState {
  if (q.index > 0) return { ...q, index: q.index - 1 }
  if (q.repeat === 'all' && q.items.length) return { ...q, index: q.items.length - 1 }
  return q
}

/** Shuffle keeps the current item first and shuffles the rest; turning it off restores order. */
export function setShuffle(q: QueueState, on: boolean, random: () => number = Math.random): QueueState {
  if (on === q.shuffle) return q
  const cur = current(q)
  if (on) {
    const rest = shuffled(
      q.items.filter((i) => i !== cur),
      random,
    )
    return {
      ...q,
      shuffle: true,
      items: cur ? [cur, ...rest] : rest,
      index: cur ? 0 : -1,
      unshuffled: q.items.map((i) => i.key),
    }
  }
  const byKey = new Map(q.items.map((i) => [i.key, i]))
  const order = (q.unshuffled ?? []).filter((k) => byKey.has(k))
  const known = new Set(order)
  const items = [...order.map((k) => byKey.get(k) as QueueItem), ...q.items.filter((i) => !known.has(i.key))]
  return {
    ...q,
    shuffle: false,
    items,
    index: cur ? items.findIndex((i) => i.key === cur.key) : -1,
    unshuffled: null,
  }
}

export function setRepeat(q: QueueState, repeat: Repeat): QueueState {
  return { ...q, repeat }
}
