import { MoreHorizontal, Star } from 'lucide-react'
import { type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { FilterButton } from '@/features/browse/view-controls'
import type { FilterGroup } from '@/features/library/api'
import { passes, type ListField } from '@/features/radio/filter'
import type { PageTools } from '@/features/shell/page-toolbar'
import type { FilterField } from '@/features/tracks/filter-builder'
import { cn } from '@/lib/utils'

/** Search, filter rules and favourites, shared by Radio and Mixes. */
export type Filter = { text: string; group: FilterGroup; favourites: boolean }
const noRules: FilterGroup = { op: 'and', rules: [] }
export const noFilter: Filter = { text: '', group: noRules, favourites: false }

export function matches<T extends { favourite?: boolean }>(
  f: Filter,
  fields: ListField<T>[],
  item: T,
  ...text: (string | null | undefined)[]
): boolean {
  if (f.favourites && !item.favourite) return false
  if (!passes(f.group, fields, item)) return false
  const q = f.text.trim().toLowerCase()
  return !q || text.some((t) => t?.toLowerCase().includes(q))
}

/** The header controls Radio and Mixes share: Favourites, Add, search and the filter rules. */
export function collectionTools({
  label,
  filter,
  onChange,
  fields,
  add,
}: {
  /** "Stations" or "Mixes". */
  label: string
  filter: Filter
  onChange: (f: Filter) => void
  /** What the filter rules can read. */
  fields: FilterField[]
  /** The Add button. */
  add: ReactNode
}): PageTools {
  return {
    add,
    favourites: {
      on: filter.favourites,
      onToggle: () => onChange({ ...filter, favourites: !filter.favourites }),
    },
    search: {
      label: `Search ${label.toLowerCase()}`,
      value: filter.text,
      onChange: (text) => onChange({ ...filter, text }),
    },
    filter: (
      <FilterButton
        what={label.toLowerCase()}
        fields={fields}
        group={filter.group}
        onChange={(group) => onChange({ ...filter, group })}
      />
    ),
  }
}

export function FavouriteButton({
  on,
  name,
  onToggle,
  variant = 'ghost',
  className,
}: {
  on: boolean
  name: string
  onToggle: () => void
  variant?: 'ghost' | 'outline'
  className?: string
}) {
  return (
    <Button
      variant={variant}
      size="icon-sm"
      aria-pressed={on}
      aria-label={on ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
      onClick={onToggle}
      className={className}
    >
      <Star className={cn('size-4', on && 'fill-current text-primary')} aria-hidden="true" />
    </Button>
  )
}

export function ItemMenu({
  name,
  onEdit,
  onDelete,
}: {
  name: string
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`More for ${name}`}>
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={onEdit}>Edit…</DropdownMenuItem>
        <DropdownMenuItem onSelect={onDelete}>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function GenrePills({ genres }: { genres: string[] }) {
  if (!genres.length) return null
  return (
    <ul aria-label="Genres" className="flex flex-wrap gap-1">
      {genres.map((g) => (
        <li key={g} className="rounded-full border-2 border-outline px-1.5 text-[11px] leading-4">
          {g}
        </li>
      ))}
    </ul>
  )
}
