import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useOutlet } from 'react-router'

import { PageShown } from '@/features/shell/phone-tools'
import { ITEM } from '@/lib/item-transition'

const GRIDS = /^\/(albums|artists|labels|playlists)(\/[^/]+)?$/
const MOST = 4 // pages kept: a label, its album, that album's artist and one more

type Entry = { id: number; key: string; pathname: string; page: ReactNode }

/** The page, over the ones it was opened from. An album, artist, label or playlist opened from a grid
 * leaves that grid mounted under it, only hidden, so going back finds it as it was: scrolled to the same
 * place, with everything it had loaded, for the picture to shrink back into. Any other page starts
 * at its top, and nothing is kept under it. */
export function KeptPages() {
  const { key, pathname } = useLocation()
  const page = useOutlet()
  const [kept, setKept] = useState<Entry[]>([])
  const [now, setNow] = useState<Entry>({ id: 0, key, pathname, page })
  const [ids, setIds] = useState(1)

  if (now.key !== key) {
    const opens = ITEM.test(pathname)
    // Back to one, or a tab's own page again, which then starts at its top.
    const back = kept.findIndex((k) => k.key === key || (!opens && k.pathname === pathname))
    if (now.pathname === pathname) setNow({ ...now, key })
    else if (back >= 0) {
      setKept(kept.slice(0, back))
      setNow({ ...kept[back], key })
    } else {
      setKept(opens && GRIDS.test(now.pathname) ? [...kept, now].slice(-MOST) : [])
      setNow({ id: ids, key, pathname, page })
      setIds(ids + 1)
    }
  }

  // Where each history entry was scrolled to: the document on phones, the page's own box on wide screens.
  const places = useRef(new Map<string, Map<EventTarget, number>>())
  const shown = useRef(key)
  useEffect(() => {
    // The browser's own would scroll the page being left, just before its picture moves.
    window.history.scrollRestoration = 'manual'
    const onScroll = (e: Event) => {
      const el = e.target === document ? document.scrollingElement : (e.target as Element)
      if (!el || !(e.target === document || el.closest('[data-page]'))) return
      const place = places.current.get(shown.current) ?? new Map<EventTarget, number>()
      places.current.set(shown.current, place.set(el, el.scrollTop))
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [])
  const keys = kept.map((k) => k.key).join()
  const before = useRef(pathname)
  useLayoutEffect(() => {
    shown.current = key
    if (before.current === pathname) return
    before.current = pathname
    const place = places.current.get(key)
    window.scrollTo?.({ top: 0 })
    document
      .querySelectorAll('[data-page]:not([hidden]) .overflow-y-auto')
      .forEach((el) => (el.scrollTop = 0))
    place?.forEach((top, el) => ((el as Element).scrollTop = top))
    const live = [key, ...keys.split(',')]
    for (const k of places.current.keys()) if (!live.includes(k)) places.current.delete(k)
  }, [key, pathname, keys])

  return [...kept, { ...now, page }].map((e) => (
    <div key={e.id} data-page="" hidden={e.id !== now.id} className="contents">
      <PageShown value={e.id === now.id}>{e.page}</PageShown>
    </div>
  ))
}
