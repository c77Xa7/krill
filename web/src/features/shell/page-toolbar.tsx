import { Bot, Search, TextSearch } from 'lucide-react'
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { AppMenu, SearchButton } from '@/features/shell/app-menu'
import { openCommandMenu } from '@/features/shell/command-menu'
import { PanelButton, openAssistant } from '@/features/shell/context-panel'
import { PageShown, phoneTools } from '@/features/shell/phone-tools'
import { ViewMenu, type Favourites } from '@/features/shell/view-menu'
import { usePhoneLayout } from '@/lib/phone'
import { useLocal } from '@/lib/connection'
import { cn } from '@/lib/utils'

/** The page's own controls, each in its fixed place in the header (DESIGN.md 2). */
export type PageTools = {
  /** What the page shows, one of a few (Cards or Map, Saved or Feed): always leftmost. */
  switcher?: ReactNode
  /** Rectangular buttons (Refresh…) and status text. */
  actions?: ReactNode
  /** Live search of this page's items, in one button with the search of everything. */
  search?: LocalSearchProps
  /** The round + button (Add…, New or import): in the top bar on phones, beside search. */
  add?: ReactNode
  /** The page's other round buttons (Change…). */
  extra?: ReactNode
  /** The View menu's parts: filter, sort, grid or column options, Favourites only. */
  filter?: ReactNode
  sort?: ReactNode
  grid?: ReactNode
  favourites?: Favourites
}

function AssistantButton() {
  const navigate = useNavigate()
  if (useLocal()) return null
  return (
    <Button
      variant="outline"
      size="icon-sm"
      aria-label="Assistant"
      title="Assistant"
      onClick={() => openAssistant(navigate)}
    >
      <Bot aria-hidden="true" />
    </Button>
  )
}

/** Every page header's buttons in one order. Left to right: what the page shows (its switcher), its
 * rectangular buttons, search, + and its other round buttons, the View menu, then the assistant, the menu
 * and the details panel's button. Phones have search, + and the View menu in the top bar, beside
 * the menu, which has the assistant. */
export function PageToolbar({ switcher, actions, search, add, extra, ...view }: PageTools) {
  const top = phoneTools.use()
  const inTop = usePhoneLayout() && top
  const shown = useContext(PageShown)
  const pageSearch = search && <PageSearch {...search} />
  const viewMenu = Object.values(view).some(Boolean) && <ViewMenu {...view} />
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2 max-lg:min-w-0 max-lg:flex-1 max-lg:flex-nowrap max-lg:justify-end max-lg:gap-3">
      {switcher && <div className="flex items-center max-lg:mr-auto max-lg:min-w-0">{switcher}</div>}
      {actions && (
        <div className={cn('flex items-center gap-2 max-lg:min-w-0', !switcher && 'max-lg:mr-auto')}>
          {actions}
        </div>
      )}
      {inTop
        ? shown &&
          createPortal(
            <>
              {pageSearch}
              {add}
              {viewMenu}
            </>,
            inTop,
          )
        : pageSearch}
      {!search && (
        <div className="hidden lg:flex">
          <SearchButton />
        </div>
      )}
      {!inTop && add}
      {extra}
      {!inTop && viewMenu}
      <div className="hidden items-center gap-2 lg:flex">
        <AssistantButton />
        <AppMenu />
        <PanelButton />
      </div>
    </div>
  )
}

export type LocalSearchProps = {
  value: string
  onChange: (value: string) => void
  /** "Search stations": the button's and the box's name. */
  label: string
}

/** `value`, once it has stopped changing for `ms`: a local search's text for a server query. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** The page's Search button: it asks whether to search this page or everything (the command menu).
 * This page's search slides a box open to the left of the button (on phones, a small box drops below
 * it, so the row of buttons never moves); typing filters the page live and Escape (or the button
 * again) clears and closes it. */
export function PageSearch({ value, onChange, label }: LocalSearchProps) {
  const [open, setOpen] = useState(!!value)
  const [menu, setMenu] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const shown = open || !!value
  // Phones: the box hangs under the button, right-aligned, but slides right to stay on screen.
  const phone = usePhoneLayout()
  const wrap = useRef<HTMLDivElement>(null)
  const [right, setRight] = useState(0)
  useLayoutEffect(() => {
    const r = wrap.current?.getBoundingClientRect()
    if (!phone || !shown || !r) return
    setRight(Math.min(0, r.right - Math.min(256, window.innerWidth - 32) - 16))
  }, [phone, shown])
  function close() {
    onChange('')
    setOpen(false)
  }
  return (
    <div ref={wrap} data-page-search="" className="relative flex items-center">
      <Input
        ref={input}
        size="sm"
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        inert={!shown}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          close()
          button.current?.focus()
        }}
        // Clicking the button itself toggles; leaving an empty box anywhere else closes it, but not
        // for the menu that opened it, which can take the focus back while it fades out.
        onBlur={(e) =>
          !value &&
          e.relatedTarget !== button.current &&
          !e.relatedTarget?.closest('[role=menu]') &&
          setOpen(false)
        }
        style={phone ? { right } : undefined}
        className={cn(
          'transition-[width,opacity,margin,padding,border-width] duration-200 ease-out',
          shown ? 'mr-2 w-44 opacity-100 sm:w-56' : 'w-0 border-0 px-0 opacity-0',
          // Phones: a popover-like box under the button.
          'max-lg:absolute max-lg:top-full max-lg:right-0 max-lg:z-40 max-lg:mt-2 max-lg:mr-0 max-lg:h-10 max-lg:text-base max-lg:shadow-hard max-lg:transition-opacity',
          shown ? 'max-lg:w-[min(16rem,calc(100vw-2rem))]' : 'max-lg:pointer-events-none',
        )}
      />
      <DropdownMenu open={menu} onOpenChange={(o) => (o && shown ? close() : setMenu(o))}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={button}
            variant={value ? 'default' : 'outline'}
            size="icon-sm"
            aria-label={shown ? 'Close search' : 'Search'}
            title={shown ? 'Close search' : 'Search'}
          >
            {shown ? <TextSearch aria-hidden="true" /> : <Search aria-hidden="true" />}
          </Button>
        </DropdownMenuTrigger>
        {/* The box or the command menu keeps the focus it took. */}
        <DropdownMenuContent
          onCloseAutoFocus={(e) => {
            if (!shown) return
            e.preventDefault()
            input.current?.focus()
          }}
        >
          <DropdownMenuItem
            onSelect={(e) => {
              // The box is inert until it opens, and the menu holds the focus until it closes, so
              // both happen before the box is focused, within the tap that shows a phone's keyboard.
              e.preventDefault()
              flushSync(() => {
                setMenu(false)
                setOpen(true)
              })
              input.current?.focus()
            }}
          >
            <TextSearch aria-hidden="true" /> {label}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openCommandMenu}>
            <Search aria-hidden="true" /> Search everything
            <span className="ml-auto pl-4 text-[12px] opacity-70 max-lg:hidden">Ctrl K</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** Fills a page's local search from `?q=`, which global search links to. */
export function useSearchParamText(set: (text: string) => void) {
  const q = useSearchParams()[0].get('q')
  useEffect(() => {
    if (q) set(q)
    // Only when ?q changes: `set` is a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])
}
