import type { SyntheticEvent } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'

import { ToastBubble } from '@/components/ui/toast-bubble'
import { useTheme } from '@/lib/theme'

// Radix closes an open popover, menu or dialog on a press or focus outside it, heard on the document.
const keep = (e: SyntheticEvent) => e.stopPropagation()

function Toaster(props: ToasterProps) {
  const { resolvedMode } = useTheme()
  return (
    // Toasts work while a popover, menu or dialog is open: it stays open, and takes neither the press
    // (pointer-events, which it turns off for the page) nor their place for screen readers (aria-live).
    <div aria-live="off" onPointerDown={keep} onFocus={keep}>
      <Sonner
        theme={resolvedMode}
        toastOptions={{
          classNames: {
            // Dark on light, light on dark: a toast is never mistaken for part of the page behind it.
            // Phones: 20% see-through, as it covers more of the page there.
            toast:
              '!pointer-events-auto !rounded-lg !border-2 !border-outline !bg-foreground !text-surface !shadow-none max-lg:!bg-foreground/80',
            description: '!text-surface/80',
            actionButton: '!bg-primary !text-primary-foreground',
            cancelButton: '!bg-surface-raised !text-foreground',
            closeButton: '!border-2 !border-outline !bg-surface-raised !text-foreground',
          },
        }}
        {...props}
      />
      <ToastBubble />
    </div>
  )
}

export { Toaster }
