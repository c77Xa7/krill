import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import { Navigate } from 'react-router'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { RADIO_OPENS_IN, RADIO_VIEWS, useRadioOpensIn } from '@/features/radio/view'
import { Section } from '@/features/settings/section'
import { useUserSettings } from '@/features/tracks/columns'
import { useLocal } from '@/lib/connection'
import { putUserSetting } from '@/lib/user-settings'
import { cn } from '@/lib/utils'

// Library views (DESIGN.md 2): every library page shows these tabs.
export const LIBRARY_TABS = [
  { to: '/albums', label: 'Albums' },
  { to: '/artists', label: 'Artists' },
  { to: '/labels', label: 'Labels' },
  { to: '/tracks', label: 'Tracks' },
  { to: '/playlists', label: 'Playlists' },
  { to: '/radio', label: 'Radio' },
  { to: '/mixes', label: 'Mixes' },
  { to: '/new-releases', label: 'New Releases' },
]

/** The tabs that work without a server (decision 210). */
export const LOCAL_TABS = ['/radio', '/mixes', '/new-releases']

type Tab = (typeof LIBRARY_TABS)[number]

const KEY = 'ui.hidden_tabs'
const ORDER = 'ui.tab_order'
const ICONS_ONLY = 'ui.tab_icons_only'

function paths(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** The library tabs the user has hidden (paths, like "/radio"), from their account settings. */
export function useHiddenTabs(): string[] {
  return paths(useUserSettings().data?.[KEY])
}

/** Whether the phone's bottom bar shows its tabs as icons without their names. */
export const useTabIconsOnly = () => useUserSettings().data?.[ICONS_ONLY] === true

/** Every library tab in the user's order; tabs missing from their order keep the default one, after. */
export function useOrderedTabs(): Tab[] {
  const order = paths(useUserSettings().data?.[ORDER])
  const local = useLocal()
  const rank = (t: Tab) => (order.includes(t.to) ? order.indexOf(t.to) : Infinity)
  return LIBRARY_TABS.filter((t) => !local || LOCAL_TABS.includes(t.to)).sort((a, b) => rank(a) - rank(b))
}

/** The library tabs the user shows, in their order; never none. */
export function useVisibleTabs() {
  const hidden = useHiddenTabs()
  const ordered = useOrderedTabs()
  const shown = ordered.filter((t) => !hidden.includes(t.to))
  return shown.length ? shown : ordered
}

/** "/" opens the first library tab the user shows. */
export function LibraryHome() {
  const settings = useUserSettings()
  const first = useVisibleTabs()[0]
  if (settings.isPending) return null
  return <Navigate to={first.to} replace />
}

export function LibraryTabsSection() {
  const qc = useQueryClient()
  const hidden = useHiddenTabs()
  const tabs = useOrderedTabs()
  const keys = tabs.map((t) => t.to)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const iconsOnly = useTabIconsOnly()
  const radioOpensIn = useRadioOpensIn()
  function save(key: string, value: string[] | boolean | string) {
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [key]: value }))
    void putUserSetting(key, value).catch(() => undefined)
  }
  const toggle = (to: string, show: boolean) =>
    save(KEY, show ? hidden.filter((h) => h !== to) : [...hidden, to])
  const move = (from: number, to: number) => save(ORDER, arrayMove(keys, from, to))
  function onDragEnd({ active, over }: DragEndEvent) {
    if (over && active.id !== over.id) move(keys.indexOf(String(active.id)), keys.indexOf(String(over.id)))
  }
  const label = (id: string | number) => tabs.find((t) => t.to === id)?.label ?? ''
  const pos = (id: string | number) => keys.indexOf(String(id)) + 1
  return (
    <Section
      title="Library Tabs"
      description="Choose which tabs the library shows and their order. Hidden tabs stay reachable from search (Ctrl K)."
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{
          screenReaderInstructions: {
            draggable:
              'To move a tab, press space or enter on its handle, use the arrow keys, then press space or enter to drop it. Escape cancels.',
          },
          announcements: {
            onDragStart: ({ active }) => `Picked up ${label(active.id)}.`,
            onDragOver: ({ over }) => (over ? `Over position ${pos(over.id)}.` : undefined),
            onDragEnd: ({ active, over }) =>
              over ? `${label(active.id)} dropped at position ${pos(over.id)}.` : 'Dropped.',
            onDragCancel: () => 'Move cancelled.',
          },
        }}
      >
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          <ol aria-label="Library tabs" className="flex max-w-sm flex-col">
            {tabs.map((t, i) => {
              const shown = !hidden.includes(t.to)
              const last = shown && tabs.every((o) => o.to === t.to || hidden.includes(o.to))
              return (
                <TabRow
                  key={t.to}
                  tab={t}
                  shown={shown}
                  last={last}
                  onToggle={(show) => toggle(t.to, show)}
                  onUp={i > 0 ? () => move(i, i - 1) : undefined}
                  onDown={i < tabs.length - 1 ? () => move(i, i + 1) : undefined}
                />
              )
            })}
          </ol>
        </SortableContext>
      </DndContext>
      <div className="flex max-w-sm flex-wrap items-center justify-between gap-3 text-sm font-semibold">
        Bottom bar on phones
        <Segmented
          size="sm"
          label="Bottom bar on phones"
          options={[
            { value: 'names', label: 'Icons and names' },
            { value: 'icons', label: 'Icons only' },
          ]}
          value={iconsOnly ? 'icons' : 'names'}
          onChange={(v) => save(ICONS_ONLY, v === 'icons')}
        />
      </div>
      <div className="flex max-w-sm flex-wrap items-center justify-between gap-3 text-sm font-semibold">
        Radio opens in
        <Segmented
          size="sm"
          label="Radio opens in"
          options={[{ value: 'last', label: 'Last used' }, ...RADIO_VIEWS]}
          value={radioOpensIn ?? 'last'}
          onChange={(v) => save(RADIO_OPENS_IN, v)}
        />
      </div>
    </Section>
  )
}

function TabRow({
  tab,
  shown,
  last,
  onToggle,
  onUp,
  onDown,
}: {
  tab: Tab
  shown: boolean
  last: boolean
  onToggle: (show: boolean) => void
  onUp?: () => void
  onDown?: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: tab.to })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        'flex items-center gap-1 rounded-md py-0.5',
        isDragging && 'relative z-10 bg-surface-raised shadow-hard',
      )}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Drag ${tab.label}`}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
      >
        <GripVertical className="size-4" aria-hidden="true" />
      </button>
      <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={shown}
          disabled={last}
          title={last ? 'At least one tab stays shown' : undefined}
          onChange={(e) => onToggle(e.target.checked)}
        />
        {tab.label}
      </label>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Move ${tab.label} up`}
        disabled={!onUp}
        onClick={onUp}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Move ${tab.label} down`}
        disabled={!onDown}
        onClick={onDown}
      >
        <ArrowDown aria-hidden="true" />
      </Button>
    </li>
  )
}
