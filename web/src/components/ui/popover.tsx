import * as React from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'

import { PHONE_SHEET } from '@/components/ui/phone-sheet'
import { PopoverTop } from '@/components/ui/sheet-grip'
import { cn } from '@/lib/utils'

const Popover = PopoverPrimitive.Root
const PopoverTrigger = PopoverPrimitive.Trigger

// Popovers, tooltips and menus open and close with one motion (animate-menu-in/out, index.css).
function PopoverContent({
  className,
  align = 'start',
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-phone-sheet=""
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'z-50 rounded-lg border-2 border-outline bg-popover p-3 text-popover-foreground shadow-hard origin-(--radix-popover-content-transform-origin) outline-none data-[state=open]:animate-menu-in data-[state=closed]:animate-menu-out',
          PHONE_SHEET,
          className,
        )}
        {...props}
      >
        <PopoverTop />
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverContent, PopoverTrigger }
