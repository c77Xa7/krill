import { useSyncExternalStore } from 'react'

/** A tiny localStorage-backed value with React subscription. */
export function createStoredValue<T>(
  key: string,
  fallback: T,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
) {
  const listeners = new Set<() => void>()
  let cache: { raw: string | null; value: T } | null = null

  function get(): T {
    const raw = storage.getItem(key)
    if (cache && cache.raw === raw) return cache.value
    let value = fallback
    if (raw !== null) {
      try {
        value = JSON.parse(raw) as T
      } catch {
        value = fallback
      }
    }
    cache = { raw, value }
    return value
  }

  function set(value: T | null) {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(value))
    listeners.forEach((l) => l())
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    const onStorage = (e: StorageEvent) => e.key === key && listener()
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
    }
  }

  function use(): T {
    return useSyncExternalStore(subscribe, get, () => fallback)
  }

  return { get, set, subscribe, use }
}

/** The same, kept in memory only: which dialog is open, say. Holds anything, not only JSON. */
export function createMemoryValue<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  const get = () => value
  const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => void listeners.delete(l)
  }
  return {
    get,
    set(next: T) {
      value = next
      listeners.forEach((l) => l())
    },
    subscribe,
    use: () => useSyncExternalStore(subscribe, get, get),
  }
}
