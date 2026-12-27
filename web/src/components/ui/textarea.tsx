import * as React from 'react'
import { cn } from '@/lib/utils'

/** Several lines of text, in the look of Input. */
function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'w-full min-w-0 rounded-lg border-2 border-outline bg-surface-raised px-3 py-2 text-[15px] font-normal text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 lg:text-sm',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
