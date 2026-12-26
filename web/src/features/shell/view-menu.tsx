import { SlidersHorizontal, Star, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { cn } from '@/lib/utils'

export type Favourites = { on: boolean; onToggle: () => void }

/** Where a ViewControl is drawn: as its line in the View menu, as what that line opens, or as the
 * mark on the View button. Outside the menu it is a round button of its own. */
type Place =
  | { as: 'item'; pick: (id: string) => void }
  | { as: 'panel'; picked: string | null; close: () => void; focusButton: () => void }
  | { as: 'mark' }
const Placed = createContext<Place | null>(null)

/** The state a control's popover or menu opens with, and what gets the focus once it closes. */
type Panel = {
  root: { open?: boolean; onOpenChange: (open: boolean) => void }
  content: { onCloseAutoFocus?: (e: Event) => void }
}

/** One of a page's view controls (filter, sort, grid options, columns): in the header it is a line of
 * the View menu, which opens the control's own popover or menu; elsewhere, its own round button. */
export function ViewControl({
  id,
  Icon,
  label,
  name = label,
  title = name,
  detail,
  count = 0,
  onOpen,
  className,
  children,
}: {
  id: 'filter' | 'sort' | 'view'
  Icon: LucideIcon
  /** Its line in the menu, without the dots: "Filter". */
  label: string
  /** Its full name, with its state: "Filter albums, 2 on". */
  name?: string
  title?: string
  /** Its state, beside its line in the menu. */
  detail?: string
  /** How many filters are on. */
  count?: number
  onOpen?: () => void
  /** Of its own button. */
  className?: string
  children: (trigger: ReactElement, panel: Panel) => ReactNode
}) {
  const place = useContext(Placed)
  if (place?.as === 'mark') {
    if (!count) return null
    return (
      <span
        data-on=""
        className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border-2 border-outline bg-surface font-mono text-[10px] text-foreground"
      >
        <span aria-hidden="true">{count}</span>
        <span className="sr-only">, {count} on</span>
      </span>
    )
  }
  if (place?.as === 'item')
    return (
      <DropdownMenuItem
        onSelect={() => {
          onOpen?.()
          place.pick(id)
        }}
      >
        <Icon aria-hidden="true" /> {label}…
        {detail && <span className="ml-auto pl-4 text-[12px] opacity-70">{detail}</span>}
      </DropdownMenuItem>
    )
  if (place)
    return children(
      // Nothing to press: it lies over the View button, so that what opens is placed there.
      <span aria-hidden="true" className="pointer-events-none absolute inset-0" />,
      {
        root: { open: place.picked === id, onOpenChange: (open) => !open && place.close() },
        content: {
          onCloseAutoFocus: (e) => {
            e.preventDefault()
            place.focusButton()
          },
        },
      },
    )
  return children(
    <Button
      variant={count ? 'default' : 'outline'}
      size="icon-sm"
      aria-label={name}
      title={title}
      className={className}
    >
      <Icon aria-hidden="true" />
    </Button>,
    { root: { onOpenChange: (open) => open && onOpen?.() }, content: {} },
  )
}

/** The header's one button for how the page is shown: its filter, sort, grid options or columns, and
 * Favourites only. It is filled while a filter is on, with how many. */
export function ViewMenu({
  filter,
  sort,
  grid,
  favourites,
}: {
  filter?: ReactNode
  sort?: ReactNode
  grid?: ReactNode
  favourites?: Favourites
}) {
  const [picked, setPicked] = useState<string | null>(null)
  /** What was picked opens once the menu has gone: until then the menu takes the focus back, which
   * would close it again. */
  const next = useRef<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const controls = (
    <>
      {filter}
      {sort}
      {grid}
    </>
  )
  return (
    <div className="relative flex">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={button}
            variant="outline"
            size="icon-sm"
            title="View options"
            className={cn(
              'has-[[data-on]]:bg-primary has-[[data-on]]:text-primary-foreground',
              favourites?.on && 'bg-primary text-primary-foreground',
            )}
          >
            <SlidersHorizontal aria-hidden="true" />
            <span className="sr-only">View options{favourites?.on && ', favourites only'}</span>
            <Placed value={{ as: 'mark' }}>{controls}</Placed>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          onCloseAutoFocus={(e) => {
            if (!next.current) return
            e.preventDefault()
            setPicked(next.current)
            next.current = null
          }}
        >
          <Placed value={{ as: 'item', pick: (id) => (next.current = id) }}>{controls}</Placed>
          {favourites && (
            <DropdownMenuCheckboxItem checked={favourites.on} onCheckedChange={favourites.onToggle}>
              <Star aria-hidden="true" /> Favourites only
            </DropdownMenuCheckboxItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Placed
        value={{
          as: 'panel',
          picked,
          close: () => setPicked(null),
          focusButton: () => button.current?.focus(),
        }}
      >
        {controls}
      </Placed>
    </div>
  )
}
