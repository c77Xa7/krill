import * as React from 'react'
import { cn } from '@/lib/utils'

// Native select on the shared control scale: default matches Button and Input (40px), sm matches Button sm (32px).
const SIZES = {
  default: 'h-10 px-3 text-sm',
  sm: 'h-8 px-2 text-[13px]',
} as const

function Select({
  className,
  size = 'default',
  ...props
}: Omit<React.ComponentProps<'select'>, 'size'> & { size?: keyof typeof SIZES }) {
  return (
    <select
      data-slot="select"
      className={cn(
        'rounded-lg border-2 border-outline bg-surface-raised font-normal text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
        SIZES[size],
        className,
      )}
      {...props}
    />
  )
}

export { Select }
