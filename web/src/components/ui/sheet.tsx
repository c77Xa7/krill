import * as React from 'react'
import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { SheetGrip } from '@/components/ui/sheet-grip'
import { cn } from '@/lib/utils'

/** A bottom sheet (DESIGN.md 3: queue, lyrics and assistant on mobile), on the Dialog primitive. */
const Sheet = DialogPrimitive.Root
const SheetTrigger = DialogPrimitive.Trigger
const SheetClose = DialogPrimitive.Close

function SheetContent({
  className,
  children,
  title,
  scroll = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  title: string
  /** False for content with its own scroller (the assistant): the sheet's body then never
   * scrolls, not even by the few pixels touch hit areas stick out below the last button. */
  scroll?: boolean
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out" />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        className={cn(
          'fixed inset-x-0 bottom-0 z-50 flex transition-none max-h-[85dvh] flex-col gap-3 rounded-t-2xl border-t-2 border-outline bg-surface px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom data-[state=open]:duration-400 data-[state=open]:ease-(--ease-out-cubic) data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 data-[state=closed]:ease-in',
          className,
        )}
        {...props}
      >
        <SheetGrip className="-mt-3 -mb-3" />
        <div className="flex items-center justify-between gap-3">
          <DialogPrimitive.Title className="text-lg font-bold">{title}</DialogPrimitive.Title>
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close">
              <XIcon aria-hidden="true" />
            </Button>
          </DialogPrimitive.Close>
        </div>
        {/* As wide as the sheet, so scrolling cuts off no shadow, thumb or focus ring at the sides. */}
        <div
          className={cn(
            '-mx-4 flex min-h-0 flex-1 flex-col px-4 pb-1',
            scroll ? 'overflow-y-auto' : 'overflow-hidden',
          )}
        >
          {children}
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

export { Sheet, SheetClose, SheetContent, SheetTrigger }
