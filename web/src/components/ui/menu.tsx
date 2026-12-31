import * as React from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { ContextMenu as CM, DropdownMenu as DM } from 'radix-ui'

import { PHONE_SHEET } from '@/components/ui/phone-sheet'
import { PopoverTop } from '@/components/ui/sheet-grip'
import { useMenuSheets } from '@/lib/phone'
import { cn } from '@/lib/utils'

// Dropdown and context menus share one look: outlined, hard shadow, accent highlight.
// Motion after animate-ui's React Aria menu: the menu fades and grows from 90% out of its trigger
// or the pointer, rows slide in one after another, and one highlight springs between items.
const look =
  'menu-rows relative z-50 min-w-48 origin-(--radix-popper-transform-origin) rounded-lg border-2 border-outline bg-popover p-1 text-popover-foreground shadow-hard outline-none data-[state=open]:animate-menu-in data-[state=closed]:animate-menu-out'
/** A menu's look and, on phones, its being a bottom sheet. With a mouse it never is one. */
function useMenuLook(className?: string) {
  const sheet = useMenuSheets()
  return {
    'data-phone-sheet': sheet ? '' : 'off',
    className: cn(look, sheet && [PHONE_SHEET, 'px-2'], className),
  }
}
const item =
  "relative flex h-9 in-data-[phone-sheet='']:h-12 in-data-[phone-sheet='']:text-base cursor-default items-center gap-2 rounded-md px-2 text-sm transition-colors duration-200 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:text-primary-foreground [&_svg]:size-4 [&_svg]:shrink-0"

/** The highlight behind the highlighted item: it springs from item to item, fades in when it appears
 * from nothing and fades out when nothing is highlighted. First child of a menu's content. */
export function MenuHighlight() {
  const ref = React.useRef<HTMLSpanElement>(null)
  React.useEffect(() => {
    const el = ref.current
    const menu = el?.parentElement
    if (!el || !menu) return
    const move = () => {
      const on = menu.querySelector<HTMLElement>('[data-highlighted], [role="option"][aria-selected="true"]')
      if (!on) {
        el.style.opacity = '0'
        return
      }
      const appearing = el.style.opacity !== '1'
      // Appearing: jump into place and fade in; otherwise spring from the last item.
      el.style.transition = appearing
        ? 'opacity 200ms ease'
        : 'translate var(--spring-snappy), height var(--spring-snappy), opacity 200ms ease'
      el.style.translate = `0 ${on.offsetTop}px`
      el.style.height = `${on.offsetHeight}px`
      el.style.opacity = '1'
    }
    move()
    const watch = new MutationObserver(move)
    watch.observe(menu, { subtree: true, attributeFilter: ['data-highlighted', 'aria-selected'] })
    return () => watch.disconnect()
  }, [])
  return (
    <span
      ref={ref}
      data-menu-highlight=""
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-1 top-0 rounded-md bg-primary opacity-0"
    />
  )
}

const DropdownMenu = DM.Root
const DropdownMenuTrigger = DM.Trigger
const DropdownMenuRadioGroup = DM.RadioGroup

function DropdownMenuContent({
  className,
  children,
  align = 'end',
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content {...useMenuLook(className)} align={align} sideOffset={sideOffset} {...props}>
        <MenuHighlight />
        <PopoverTop menu />
        {children}
      </DM.Content>
    </DM.Portal>
  )
}
function DropdownMenuItem({ className, ...props }: React.ComponentProps<typeof DM.Item>) {
  return <DM.Item className={cn(item, className)} {...props} />
}
function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof DM.RadioItem>) {
  return (
    <DM.RadioItem className={cn(item, 'pl-7 relative', className)} {...props}>
      <DM.ItemIndicator className="absolute left-2 size-2 animate-check-pop rounded-full bg-current" />
      {children}
    </DM.RadioItem>
  )
}
function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DM.CheckboxItem>) {
  return (
    <DM.CheckboxItem className={cn(item, className)} {...props}>
      {children}
      <DM.ItemIndicator className="ml-auto animate-check-pop pl-4">
        <Check aria-hidden="true" />
      </DM.ItemIndicator>
    </DM.CheckboxItem>
  )
}
function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof DM.Label>) {
  return (
    <DM.Label
      className={cn('px-2 py-1.5 text-[12px] font-semibold text-muted-foreground', className)}
      {...props}
    />
  )
}
function DropdownMenuSeparator() {
  return <DM.Separator className="my-1 h-0.5 bg-outline/40" />
}

// A parent item that opens its child actions to the side.
// While it is highlighted too, the highlight behind it shows: its text is the highlight's.
const subTrigger = cn(item, 'not-data-[highlighted]:data-[state=open]:bg-accent')
const SubMenu = React.createContext<{ open: boolean; setOpen: (open: boolean) => void } | null>(null)
function DropdownMenuSub({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  return (
    <SubMenu value={{ open, setOpen }}>
      <DM.Sub open={open} onOpenChange={setOpen}>
        {children}
      </DM.Sub>
    </SubMenu>
  )
}
const GAP = 4
const STRIP = 32 // the parent menu's icons, left in sight under a submenu on top of it
/** Where a submenu goes: beside its parent item, or in a window with no room on either side on top of
 * the parent menu, just under the item (above it near the bottom), scrolling if it must. The item
 * stays in sight, so the click that follows the hover does not land on an action. */
function useSubPlace() {
  const [place, setPlace] = React.useState<{
    sideOffset: number
    align?: 'start' | 'end'
    alignOffset?: number
    style?: React.CSSProperties
  }>({ sideOffset: GAP })
  const ref = React.useCallback((el: HTMLDivElement | null) => {
    const parent = el && document.getElementById(el.getAttribute('aria-labelledby') ?? '')
    if (!parent) return
    const at = parent.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const width = el.offsetWidth
    if (width + GAP <= Math.max(clientWidth - at.right, at.left)) return setPlace({ sideOffset: GAP })
    const left = Math.max(GAP, Math.min(at.left + STRIP, clientWidth - width - GAP))
    const below = clientHeight - at.bottom
    const above = el.offsetHeight > below && at.top > below
    setPlace({
      sideOffset: left - at.right,
      align: above ? 'end' : 'start',
      alignOffset: at.height,
      style: { maxHeight: (above ? at.top : below) - GAP, overflowY: 'auto' },
    })
  }, [])
  return { ref, ...place }
}
/** On phones a tap on the parent of an open sheet closes it again. Not a mouse click: hovering
 * has opened the sheet by then. */
function useParentTap(onClick?: React.MouseEventHandler<HTMLDivElement>) {
  const sub = React.useContext(SubMenu)
  const phone = useMenuSheets()
  return (e: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(e)
    if (!phone || !sub?.open || (e.nativeEvent as PointerEvent).pointerType === 'mouse') return
    e.preventDefault() // Radix would keep it open
    sub.setOpen(false)
  }
}
function DropdownMenuSubTrigger({
  className,
  children,
  onClick,
  ...props
}: React.ComponentProps<typeof DM.SubTrigger>) {
  return (
    <DM.SubTrigger className={cn(subTrigger, className)} onClick={useParentTap(onClick)} {...props}>
      {children}
      <ChevronRight className="ml-auto" aria-hidden="true" />
    </DM.SubTrigger>
  )
}
function DropdownMenuSubContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DM.SubContent>) {
  const sub = React.useContext(SubMenu)
  return (
    <DM.Portal>
      <DM.SubContent {...useMenuLook(className)} {...useSubPlace()} {...props}>
        <MenuHighlight />
        <PopoverTop menu onClose={() => sub?.setOpen(false)} />
        {children}
      </DM.SubContent>
    </DM.Portal>
  )
}

const ContextMenu = CM.Root
const ContextMenuTrigger = CM.Trigger
function ContextMenuContent({ className, children, ...props }: React.ComponentProps<typeof CM.Content>) {
  return (
    <CM.Portal>
      <CM.Content {...useMenuLook(className)} {...props}>
        <MenuHighlight />
        <PopoverTop menu />
        {children}
      </CM.Content>
    </CM.Portal>
  )
}
function ContextMenuItem({ className, ...props }: React.ComponentProps<typeof CM.Item>) {
  return <CM.Item className={cn(item, className)} {...props} />
}
function ContextMenuSub({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  return (
    <SubMenu value={{ open, setOpen }}>
      <CM.Sub open={open} onOpenChange={setOpen}>
        {children}
      </CM.Sub>
    </SubMenu>
  )
}
function ContextMenuSubTrigger({
  className,
  children,
  onClick,
  ...props
}: React.ComponentProps<typeof CM.SubTrigger>) {
  return (
    <CM.SubTrigger className={cn(subTrigger, className)} onClick={useParentTap(onClick)} {...props}>
      {children}
      <ChevronRight className="ml-auto" aria-hidden="true" />
    </CM.SubTrigger>
  )
}
function ContextMenuSubContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CM.SubContent>) {
  const sub = React.useContext(SubMenu)
  return (
    <CM.Portal>
      <CM.SubContent {...useMenuLook(className)} {...useSubPlace()} {...props}>
        <MenuHighlight />
        <PopoverTop menu onClose={() => sub?.setOpen(false)} />
        {children}
      </CM.SubContent>
    </CM.Portal>
  )
}
function ContextMenuSeparator() {
  return <CM.Separator className="my-1 h-0.5 bg-outline/40" />
}

export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
}
