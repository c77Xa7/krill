import * as React from 'react'
import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { SheetGrip } from '@/components/ui/sheet-grip'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close

// Phones (under md): a bottom sheet like SheetContent (DESIGN.md 3) that fades in in its place: a tall
// form sliding up stutters on a phone.
const PHONE =
  'max-md:transition-none max-md:top-auto max-md:bottom-(--keyboard,0px) max-md:left-0 max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:max-h-[calc(92dvh-var(--keyboard,0px))] max-md:rounded-t-2xl max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:px-4 max-md:pt-3 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] max-md:shadow-none max-md:data-[state=open]:animate-in max-md:data-[state=open]:fade-in-0 max-md:data-[state=open]:duration-120 max-md:data-[state=closed]:animate-out max-md:data-[state=closed]:fade-out-0 max-md:data-[state=closed]:duration-120'

function DialogContent({
  className,
  children,
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out max-md:backdrop-blur-none max-md:[animation-duration:120ms]" />
      <DialogPrimitive.Content
        className={cn(
          'panel fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-4 p-6 shadow-hard-lg outline-none data-[state=open]:animate-dialog-in data-[state=closed]:animate-dialog-out',
          PHONE,
          className,
        )}
        onOpenAutoFocus={(e) => {
          onOpenAutoFocus?.(e)
          // On touch screens focusing a field opens the keyboard over the sheet before it is read:
          // focus the dialog itself instead.
          if (!e.defaultPrevented && window.matchMedia?.('(pointer: coarse)').matches) {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }
        }}
        {...props}
      >
        <SheetGrip className="-mt-3 -mb-4 md:hidden" />
        {children}
        <DialogPrimitive.Close asChild>
          <Button variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="Close">
            <XIcon aria-hidden="true" />
          </Button>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('pr-10 text-xl font-bold', className)} {...props} />
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-muted-foreground', className)} {...props} />
}

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger }
