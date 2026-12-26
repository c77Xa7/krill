import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router'

import { Button } from '@/components/ui/button'
import { Wordmark } from '@/components/wordmark'
import { PageToolbar, type PageTools } from '@/features/shell/page-toolbar'
import { useOrderedTabs, useVisibleTabs } from '@/features/settings/library-tabs'
import { cn } from '@/lib/utils'

export { LIBRARY_TABS } from '@/features/settings/library-tabs'

// Settings and the pages it opens: the only places a title sits beside krill.
const SETTINGS_AREA = ['/settings', '/health', '/tidy', '/jobs', '/history', '/downloads', '/import']

/** The krill wordmark (back to the library), then, in Settings and the pages it opens, a dot and
 * the page's title: "krill · Settings". Everywhere else the title is for screen readers only.
 * Desktop only for the wordmark and dot: phones have the wordmark in the top bar. */
function Masthead({ title }: { title: ReactNode }) {
  const { pathname } = useLocation()
  const showTitle = inSettingsArea(pathname)
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Link to="/" aria-label="Krill, go to the library" className="hidden shrink-0 rounded-md lg:flex">
        <Wordmark className="text-[30px]" />
      </Link>
      {showTitle ? (
        <>
          <span aria-hidden="true" className="hidden text-[30px] leading-tight font-bold lg:inline">
            ·
          </span>
          <h1 className="min-w-0 truncate text-[30px] leading-tight max-lg:text-2xl">{title}</h1>
        </>
      ) : (
        <h1 className="sr-only">{title}</h1>
      )}
    </div>
  )
}

type Box = { x: number; y: number; w: number; h: number }
// The fill's last slide. Each page mounts its own header (and may mount it again when its data
// loads), so a new header picks the slide up where the last one was: from the tab you were on to
// the one you chose, continuing mid-way if it is the same slide.
let slide: { from: Box | null; to: Box; at: number } | null = null
const SLIDE_MS = 400 // the length of --spring-snappy

/** The filled tab's colour, sliding from the tab you were on to the one you chose. */
function TabSlide() {
  const ref = useRef<HTMLSpanElement>(null)
  const { pathname } = useLocation()
  useLayoutEffect(() => {
    const el = ref.current
    const tab = el?.parentElement?.querySelector<HTMLElement>('a[aria-current="page"]')
    if (!el || !tab) return
    if (!tab.offsetWidth) return // kept under an opened item
    const measure = () => ({ x: tab.offsetLeft, y: tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight })
    const to = measure()
    const now = performance.now()
    const same = slide && slide.to.x === to.x && slide.to.w === to.w
    const current = same && slide ? slide : { from: slide?.to ?? null, to, at: now }
    slide = current
    const { from, at } = current
    const put = (b: Box) => {
      el.style.translate = `${b.x}px ${b.y}px`
      el.style.width = `${b.w}px`
      el.style.height = `${b.h}px`
    }
    el.style.transition = 'none'
    put(from ?? to)
    el.style.opacity = '1'
    const elapsed = now - at
    if (from && elapsed < SLIDE_MS) {
      void el.offsetWidth // commit the start before gliding
      el.style.transition = 'translate var(--spring-snappy), width var(--spring-snappy)'
      el.style.transitionDelay = `${-elapsed}ms`
    }
    put(to)
    // The tabs grow when the font arrives after the page, or the style changes.
    const resize = new ResizeObserver(() => {
      const box = measure()
      if (!box.w || (box.x === current.to.x && box.w === current.to.w)) return
      current.to = box
      put(box)
    })
    for (const link of el.parentElement?.querySelectorAll('a') ?? [])
      resize.observe(link, { box: 'border-box' })
    return () => resize.disconnect()
  }, [pathname])
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 rounded-full border-2 border-outline bg-primary opacity-0"
    />
  )
}

const HEAD = 'flex flex-wrap items-center gap-x-5 gap-y-2 border-b-2 border-outline px-6 py-4'
// Phones: row two of the sticky top, under krill and its buttons (DESIGN.md 3).
const PHONE_ROW =
  'max-lg:sticky max-lg:top-[calc(var(--safe-top)+var(--http-h,0px)+var(--phone-top,0px))] max-lg:z-20 max-lg:flex-nowrap max-lg:px-4 max-lg:py-2'
// Phones: a library page's buttons float over the page, with no bar behind them; taps between
// them reach the page. Settings-area pages keep the bar, as their title sits in it.
const FLOAT =
  'max-lg:gap-x-0 max-lg:pointer-events-none max-lg:border-b-0 max-lg:[&_:is(button,a,input,select)]:pointer-events-auto'

const inSettingsArea = (pathname: string) =>
  SETTINGS_AREA.some((p) => pathname === p || pathname.startsWith(`${p}/`))

/** Phones show the header row only when it has something to show: buttons other than search, + and
 * the View menu, which are in the top bar, or a Settings-area title. Otherwise it stays for screen readers (its h1). */
function headClass(pathname: string, tools: PageTools, more = false) {
  const visible = more || inSettingsArea(pathname) || !!(tools.switcher || tools.actions || tools.extra)
  // A hidden row takes no room: sticky would beat sr-only's position and leave a gap.
  if (!visible) return cn(HEAD, 'max-lg:sr-only')
  return cn(HEAD, PHONE_ROW, inSettingsArea(pathname) ? 'max-lg:bg-surface' : FLOAT)
}

/** The library header row: krill, the library tabs, then the page's buttons, search and the menu
 * in their fixed order (PageToolbar). The filled tab says where you are. */
export function BrowseHeader({ title, ...tools }: { title: ReactNode } & PageTools) {
  const { pathname } = useLocation()
  // The tabs the user shows (Settings, Library tabs), and the one they are on even if hidden.
  const visible = useVisibleTabs()
  const tabs = useOrderedTabs().filter((t) => t.to === pathname || visible.includes(t))
  return (
    <div data-browse-header="" className={headClass(pathname, tools)}>
      <Masthead title={title} />
      {/* Phones have the tabs in the bottom block. */}
      <nav
        aria-label="Library views"
        className="relative -mx-1 flex gap-1 overflow-x-auto px-1 py-0.5 max-lg:hidden"
      >
        <TabSlide />
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.to === '/tracks'}
            className={({ isActive }) =>
              cn(
                'relative shrink-0 rounded-full border-2 border-transparent px-3 py-1 text-[13px] font-medium whitespace-nowrap transition-colors duration-200',
                isActive
                  ? 'font-semibold text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <PageToolbar {...tools} />
    </div>
  )
}

/** The header of a page outside the library (Settings, History, Jobs…): krill (with the title in
 * the Settings area), the page's buttons, search and the menu, with a description (not on phones,
 * where it crowds the top row) and anything else (steps) underneath. */
export function PageHeader({
  title,
  description,
  children,
  ...tools
}: {
  title: string
  description?: string
  children?: ReactNode
} & PageTools) {
  const { pathname } = useLocation()
  return (
    <div data-browse-header="" className={headClass(pathname, tools, !!children)}>
      <Masthead title={<span className="font-bold">{title}</span>} />
      <PageToolbar {...tools} />
      {description && <p className="basis-full text-muted-foreground max-lg:hidden">{description}</p>}
      {children && <div className="basis-full">{children}</div>}
    </div>
  )
}

/** The top of an artist's, label's or playlist's page: the picture, with its name, counts and buttons to its right on
 * every screen size. */
export function ItemHead({
  picture,
  name,
  detail,
  children,
}: {
  picture: ReactNode
  name: string
  detail?: string
  children: ReactNode
}) {
  return (
    <div className="flex items-center gap-4">
      <div data-hero="" className="w-40 shrink-0 max-sm:w-36">
        {picture}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="line-clamp-3 text-lg font-semibold wrap-break-word">{name}</p>
        {detail && <p className="text-muted-foreground">{detail}</p>}
        <div className="mt-2 flex flex-wrap gap-3">{children}</div>
      </div>
    </div>
  )
}

export { AlbumGrid } from '@/features/browse/cover-grid'

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-[44ch] text-center">
        <h2 className="text-xl font-bold">{title}</h2>
        {children && <div className="mt-2 text-muted-foreground">{children}</div>}
      </div>
    </div>
  )
}

/** Loads the next page as it scrolls near the view; the button stays for keyboards and for
 * browsers without IntersectionObserver. */
export function LoadMore({ next, loading }: { next: () => unknown; loading: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || loading || typeof IntersectionObserver === 'undefined') return
    // Reconnects after each page, so a screen the new page doesn't fill loads the next one.
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && next(), { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [next, loading])
  return (
    <div ref={ref} className="mt-6 flex justify-center">
      <Button variant="outline" onClick={() => next()} disabled={loading}>
        {loading ? 'Loading…' : 'Load more'}
      </Button>
    </div>
  )
}
