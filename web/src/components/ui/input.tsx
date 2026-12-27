import * as React from 'react'
import { cn } from '@/lib/utils'

// The shared control scale: default matches Button and Select (40px), sm matches their sm (32px).
const SIZES = {
  default: 'h-10 px-3 text-[15px] lg:text-sm',
  sm: 'h-8 px-2 text-[13px]',
} as const

function Input({
  className,
  type,
  size = 'default',
  ...props
}: Omit<React.ComponentProps<'input'>, 'size'> & { size?: keyof typeof SIZES }) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'w-full min-w-0 rounded-lg border-2 border-outline bg-surface-raised font-normal text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:outline-destructive',
        SIZES[size],
        className,
      )}
      {...props}
    />
  )
}

export { Input }
