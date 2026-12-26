import {
  CalendarPlus,
  Disc3,
  Ellipsis,
  ListMusic,
  Music,
  Radio,
  Search,
  Tag,
  Users,
  Waves,
  type LucideIcon,
} from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { Link, useLocation } from 'react-router'

import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { TabIndicator } from '@/components/ui/tab-indicator'
import { Wordmark } from '@/components/wordmark'
import { AssistantPanel, usePending } from '@/features/assistant/assistant-panel'
import { MiniPlayer } from '@/features/player/mini-player'
import { AppMenu } from '@/features/shell/app-menu'
import { openCommandMenu } from '@/features/shell/command-menu'
import { OfflineBanner } from '@/features/shell/offline-banner'
import { ReadOnlyBanner } from '@/features/shell/read-only-banner'
import { phoneTools } from '@/features/shell/phone-tools'
import { topBarNote } from '@/features/shell/top-bar-note'
import { useTabIconsOnly, useVisibleTabs } from '@/features/settings/library-tabs'
import { useHeightVar } from '@/lib/height-var'
import { cn } from '@/lib/utils'

/** The phone's top rows (DESIGN.md 3): krill, the page's search and View menu (put here by its
 * PageToolbar; search of everything on pages without a search) and the menu, with the status banners
 * under them. Sticky, so the page scrolls behind it; the page's other buttons sit in the row under it
 * (`BrowseHeader`, `PageHeader`). */
export function MobileTopBar({ covered }: { covered: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useHeightVar(ref, '--phone-top')
  const note = topBarNote.use()
  const menu = useRef<HTMLButtonElement>(null)
  const [assistant, setAssistant] = useState(false)
  const waiting = usePending().data?.count ?? 0
  return (
    <div
      ref={ref}
      data-top-bar=""
      data-on-accent=""
      inert={covered}
      className="sticky top-[calc(var(--safe-top)+var(--http-h,0px))] z-30 border-b-2 border-outline bg-surface lg:hidden"
    >
      <header data-bubble-room="" className="flex items-center gap-2 px-4 py-2">
        <Link to="/" aria-label="Krill, go to the library" className="rounded-md">
          <Wordmark className="text-2xl" />
        </Link>
        {note && (
          <span aria-hidden="true" className="font-mono text-[13px] text-muted-foreground tabular-nums">
            {note}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            data-global-search=""
            variant="outline"
            size="icon"
            aria-label="Search"
            onClick={openCommandMenu}
          >
            <Search aria-hidden="true" />
          </Button>
          <div ref={(el) => phoneTools.set(el)} className="contents" />
          <AppMenu ref={menu} size="icon" assistant={{ waiting, onOpen: () => setAssistant(true) }} />
        </div>
      </header>
      {/* The assistant as a bottom sheet, with the same proposal review flow as the desktop tab. Not
          in Android Auto (PROJECT.md 6.12). */}
      <Sheet open={assistant} onOpenChange={setAssistant}>
        <SheetContent
          title="Assistant"
          className="h-[85dvh]"
          scroll={false}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            menu.current?.focus()
          }}
        >
          <AssistantPanel />
        </SheetContent>
      </Sheet>
      <OfflineBanner />
      <ReadOnlyBanner />
    </div>
  )
}

const ICONS: Record<string, LucideIcon> = {
  '/albums': Disc3,
  '/artists': Users,
  '/labels': Tag,
  '/tracks': Music,
  '/playlists': ListMusic,
  '/radio': Radio,
  '/mixes': Waves,
  '/new-releases': CalendarPlus,
}
const SHORT: Record<string, string> = { '/new-releases': 'New' }
const TAB_MIN = 44 // the narrowest a tab may be: the phone tap target

/** The window's width, for how many tabs fit. */
function useWidth() {
  return useSyncExternalStore(
    (on) => {
      window.addEventListener('resize', on)
      return () => window.removeEventListener('resize', on)
    },
    () => window.innerWidth,
  )
}

/** The phone's bottom block: the mini player while something plays, then the library tabs the user
 * shows, in their order (Settings, Library tabs). Sticky over the page, which scrolls behind it.
 * Tabs that don't fit go in a More sheet: nothing here scrolls sideways. `covered`: now playing is
 * open over it; `sheet`: or still shrinking into the mini player, which only keeps its place. */
export function PhoneBottom({
  player,
  covered,
  sheet,
}: {
  player: boolean
  covered: boolean
  sheet: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useHeightVar(ref, '--phone-bottom')
  const { pathname } = useLocation()
  const tabs = useVisibleTabs()
  const iconsOnly = useTabIconsOnly()
  const fit = Math.max(2, Math.floor((useWidth() - 28) / TAB_MIN))
  const shown = tabs.length > fit ? tabs.slice(0, fit - 1) : tabs
  const rest = tabs.slice(shown.length)
  const isOn = (to: string) => pathname === to || pathname.startsWith(`${to}/`)
  return (
    <div
      ref={ref}
      data-bottom-bar=""
      inert={covered}
      // A tap that lands beside the panel (its margin, under the tabs) goes to the tab above it.
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const tabs = e.currentTarget.querySelectorAll<HTMLElement>('nav li > *')
        for (const t of tabs) {
          const b = t.getBoundingClientRect()
          if (e.clientX >= b.left && e.clientX < b.right) return t.click()
        }
      }}
      className="sticky bottom-0 z-30 -mt-(--phone-bottom,0px) overflow-x-clip px-3 pt-2 pb-[max(0.875rem,calc(env(safe-area-inset-bottom)+0.5rem))] lg:hidden"
    >
      <div className="panel shadow-hard">
        {player && <MiniPlayer hidden={sheet} />}
        <nav aria-label="Main">
          <ul className="relative flex">
            {/* The current tab's pill slides between tabs, as the wide screen's tabs do. */}
            <TabIndicator
              selector='[aria-current="page"] [data-tab-mark]'
              className="rounded-full border-2 border-outline bg-primary"
            />
            {shown.map((t) => (
              <li key={t.to} className="min-w-0 flex-1">
                <TabLink
                  to={t.to}
                  label={SHORT[t.to] ?? t.label}
                  name={t.label}
                  Icon={ICONS[t.to] ?? Disc3}
                  on={isOn(t.to)}
                  iconsOnly={iconsOnly}
                />
              </li>
            ))}
            {rest.length > 0 && (
              <li className="min-w-0 flex-1">
                <MoreTabs tabs={rest} on={rest.some((t) => isOn(t.to))} iconsOnly={iconsOnly} />
              </li>
            )}
          </ul>
        </nav>
      </div>
    </div>
  )
}

// h-14: as tall as the mini player above.
const TAB =
  'flex h-14 w-full flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] leading-tight font-medium'

/** A tab's icon. A link's pill is the sliding TabIndicator; `filled` draws it here instead (More). */
function TabMark({
  Icon,
  on,
  iconsOnly,
  filled = false,
}: {
  Icon: LucideIcon
  on: boolean
  /** No name under it: a bigger icon takes its room. */
  iconsOnly: boolean
  filled?: boolean
}) {
  return (
    <span
      data-tab-mark
      className={cn(
        'relative flex items-center justify-center rounded-full border-2 border-transparent transition-colors',
        iconsOnly ? 'h-9 w-full max-w-13' : 'h-6.5 w-10',
        on && 'text-primary-foreground',
        on && filled && 'border-outline bg-primary',
      )}
    >
      <Icon className={iconsOnly ? 'size-6' : 'size-4'} aria-hidden="true" />
    </span>
  )
}

function TabLink({
  to,
  label,
  name,
  Icon,
  on,
  iconsOnly,
}: {
  to: string
  label: string
  name: string
  Icon: LucideIcon
  on: boolean
  iconsOnly: boolean
}) {
  return (
    <Link
      to={to}
      aria-current={on ? 'page' : undefined}
      aria-label={iconsOnly || label !== name ? name : undefined}
      className={cn(TAB, on ? 'font-bold text-foreground' : 'text-muted-foreground')}
    >
      <TabMark Icon={Icon} on={on} iconsOnly={iconsOnly} />
      {!iconsOnly && <span className="max-w-full truncate">{label}</span>}
    </Link>
  )
}

function MoreTabs({
  tabs,
  on,
  iconsOnly,
}: {
  tabs: { to: string; label: string }[]
  on: boolean
  iconsOnly: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className={cn(TAB, on ? 'font-bold text-foreground' : 'text-muted-foreground')}>
        <TabMark Icon={Ellipsis} on={on} iconsOnly={iconsOnly} filled />
        <span className={cn(iconsOnly && 'sr-only')}>More</span>
      </SheetTrigger>
      <SheetContent title="More Tabs">
        <ul className="flex flex-col gap-1">
          {tabs.map((t) => {
            const Icon = ICONS[t.to] ?? Disc3
            return (
              <li key={t.to}>
                <Link
                  to={t.to}
                  onClick={() => setOpen(false)}
                  className="flex min-h-12 items-center gap-3 rounded-lg px-3 font-semibold hover:bg-accent"
                >
                  <Icon className="size-5" aria-hidden="true" /> {t.label}
                </Link>
              </li>
            )
          })}
        </ul>
      </SheetContent>
    </Sheet>
  )
}
