import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Slot } from 'radix-ui'

const buttonVariants = cva(
  // Krill: 2px outline, hard offset shadow and press effect on raised buttons (DESIGN.md 1.4).
  // On touch screens an invisible ::after grows the target to at least 44px (DESIGN.md 3) without
  // changing the button's size or look.
  "group/button relative inline-flex shrink-0 pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0px,calc((100%_-_44px)/2))] pointer-coarse:after:content-[''] items-center justify-center rounded-lg border-2 border-outline text-sm font-semibold whitespace-nowrap select-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'press bg-primary text-primary-foreground',
        outline: 'press bg-surface-raised text-foreground hover:bg-accent',
        secondary: 'press bg-secondary text-secondary-foreground hover:bg-accent',
        ghost: 'border-transparent hover:bg-accent',
        destructive: 'press bg-destructive text-destructive-foreground',
        link: 'border-transparent text-foreground underline underline-offset-4 decoration-2 hover:decoration-primary',
      },
      size: {
        default: 'h-10 gap-2 px-4',
        sm: 'h-8 gap-1.5 px-3 text-[0.8rem]',
        lg: 'h-12 gap-2 px-6 text-base',
        pill: 'h-12 gap-2 rounded-full px-6 text-base',
        icon: 'size-10 rounded-full',
        'icon-sm': 'size-8 rounded-full',
      },
    },
    compoundVariants: [
      // Phones: raised round buttons are as tall as the rectangular ones beside them (40px).
      {
        size: 'icon-sm',
        variant: ['default', 'outline', 'secondary', 'destructive'],
        className: 'max-lg:size-10',
      },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
