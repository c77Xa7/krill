import type { ReactNode } from 'react'

import { TabIndicator } from '@/components/ui/tab-indicator'
import { cn } from '@/lib/utils'

export type SegmentedOption<T extends string> = {
  value: T
  label: ReactNode
  /** Shown before the label; with `iconOnly` the label becomes the accessible name and tooltip. */
  icon?: ReactNode
}

// track: options in an outlined track, the chosen one filled with the text colour (mode switch,
//   view toggles). accent: loose pills, the chosen one filled with the accent (tab bars).
// Heights follow the control scale: the track's border and padding add 8px, so default is 40px
// and sm is 32px like Button, Input and Select.
const LIST = {
  track: 'rounded-full border-2 border-outline bg-surface-raised p-0.5',
  accent: 'gap-0.5',
}
const MARK = {
  track: 'rounded-full bg-foreground',
  accent: 'rounded-full border-2 border-outline bg-primary',
}
const ITEM = {
  track: { on: 'text-background', off: 'text-muted-foreground hover:text-foreground' },
  accent: {
    on: 'font-semibold text-primary-foreground',
    off: 'text-muted-foreground hover:text-foreground',
  },
}
const SIZE = {
  default: 'h-8 px-3 text-[13px]',
  sm: 'h-6 px-2.5 text-[12px]',
}

/**
 * One choice out of a few, with a highlight that slides to the chosen option (TabIndicator).
 * Every tab bar, view toggle and segmented choice in Krill uses this, so they all move the same.
 * `tabs` makes it a tablist whose tabs control `controls`; otherwise it is a radio group.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  variant = 'track',
  size = 'default',
  iconOnly = false,
  phoneIcons = false,
  fill = false,
  tabs,
  className,
  itemClassName,
}: {
  label: string
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (v: T) => void
  variant?: keyof typeof LIST
  size?: keyof typeof SIZE
  iconOnly?: boolean
  /** Phones: icons only, 40px tall like the round buttons beside it (header view toggles). */
  phoneIcons?: boolean
  /** Options share the full width. */
  fill?: boolean
  tabs?: { controls: string }
  className?: string
  itemClassName?: string
}) {
  return (
    <div
      role={tabs ? 'tablist' : 'radiogroup'}
      aria-label={label}
      className={cn('relative flex', LIST[variant], className)}
    >
      <TabIndicator className={MARK[variant]} />
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role={tabs ? 'tab' : 'radio'}
            {...(tabs ? { 'aria-selected': on, 'aria-controls': tabs.controls } : { 'aria-checked': on })}
            title={(iconOnly || phoneIcons) && typeof o.label === 'string' ? o.label : undefined}
            onClick={() => onChange(o.value)}
            className={cn(
              // Touch screens: a 44px hit area past the visible pill, as Button has.
              "relative flex shrink-0 items-center justify-center gap-1.5 rounded-full border-2 border-transparent font-medium whitespace-nowrap transition-colors duration-200 pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0px,calc((100%_-_44px)/2))] pointer-coarse:after:content-[''] [&_svg]:size-4 [&_svg]:shrink-0",
              SIZE[size],
              phoneIcons && 'max-lg:h-8 max-lg:px-2.5',
              fill && 'flex-1',
              ITEM[variant][on ? 'on' : 'off'],
              itemClassName,
            )}
          >
            {o.icon}
            {iconOnly ? (
              <span className="sr-only">{o.label}</span>
            ) : phoneIcons ? (
              <span className="max-lg:sr-only">{o.label}</span>
            ) : (
              o.label
            )}
          </button>
        )
      })}
    </div>
  )
}
