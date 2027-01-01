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
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useQuery } from '@tanstack/react-query'
import { ArrowRightLeft, GripVertical, InfinityIcon, Volume2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { TrackArt } from '@/features/library/cover'
import { formatDuration, plural } from '@/features/library/format'
import { player, usePlayer } from '@/features/player'
import type { QueueItem } from '@/features/player/queue'
import { clientPrefs, getDecisions, useDevicePrefs } from '@/features/transcode/api'
import { cn } from '@/lib/utils'

const title = (i: QueueItem) => i.track.title ?? i.track.file_name

/** Labels of the queued tracks this device would get transcoded (PROJECT.md 6.11). */
function useTranscoded(trackIds: number[]): Map<number, string> {
  const prefs = useDevicePrefs()
  const ids = [...new Set(trackIds)].sort((a, b) => a - b)
  const decisions = useQuery({
    queryKey: ['transcode-decisions', ids, prefs],
    queryFn: () => getDecisions(ids, clientPrefs(prefs)),
    enabled: prefs.policy !== 'never' && ids.length > 0,
    staleTime: 60_000,
  })
  return new Map(decisions.data?.filter((d) => d.transcoded).map((d) => [d.track_id, d.label]))
}

/** The play queue: drag (or keyboard) to reorder, click to jump, remove items, clear. */
export function QueuePanel() {
  const s = usePlayer()
  const q = s.queue
  const dj = s.autoDj || s.dj !== null
  const keys = q.items.map((i) => i.key)
  const transcoded = useTranscoded(q.items.map((i) => i.track.id))
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  if (!q.items.length) return <p className="text-muted-foreground">The queue is empty.</p>

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return
    player.move(String(active.id), keys.indexOf(String(over.id)))
  }
  const pos = (id: string | number) => keys.indexOf(String(id)) + 1

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 text-[13px]">
        <span className="text-muted-foreground">{plural(q.items.length, 'track')}</span>
        <span className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={dj}
            title="Go on with similar tracks when the queue ends"
            className={cn(dj && 'text-primary')}
            onClick={() => player.setAutoDj(!dj)}
          >
            <InfinityIcon aria-hidden="true" /> Auto-DJ
          </Button>
          <Button variant="ghost" size="sm" onClick={() => player.clear()}>
            Clear
          </Button>
        </span>
      </div>
      {s.dj && <p className="text-[13px] text-muted-foreground">Auto-DJ plays {s.dj.label}.</p>}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{
          screenReaderInstructions: {
            draggable:
              'To move a track, press space or enter on its handle, use the arrow keys, then press space or enter to drop it. Escape cancels.',
          },
          announcements: {
            onDragStart: ({ active }) => `Picked up position ${pos(active.id)}.`,
            onDragOver: ({ over }) => (over ? `Over position ${pos(over.id)}.` : undefined),
            onDragEnd: ({ over }) => (over ? `Dropped at position ${pos(over.id)}.` : 'Dropped.'),
            onDragCancel: () => 'Move cancelled.',
          },
        }}
      >
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          <ol aria-label="Queue" className="flex flex-col">
            {q.items.map((item, i) => (
              <QueueRow
                key={item.key}
                item={item}
                position={i + 1}
                isCurrent={i === q.index}
                transcodeLabel={transcoded.get(item.track.id)}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
    </div>
  )
}

function QueueRow({
  item,
  position,
  isCurrent,
  transcodeLabel,
}: {
  item: QueueItem
  position: number
  isCurrent: boolean
  transcodeLabel?: string
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.key })
  const t = item.track
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      aria-current={isCurrent ? 'true' : undefined}
      className={cn(
        'flex items-center gap-1 rounded-md py-1 pr-1',
        isCurrent && 'ring-2 ring-primary ring-inset',
        isDragging && 'relative z-10 bg-surface-raised shadow-hard',
      )}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Move ${title(item)}, position ${position}`}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
      >
        <GripVertical className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => void player.jumpTo(item.key)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left"
      >
        <TrackArt track={t} className="max-lg:hidden" />
        {isCurrent && <Volume2 className="size-4 shrink-0 text-primary" aria-label="Now playing" />}
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[13px]', isCurrent && 'font-semibold')}>
            {title(item)}
          </span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {t.artist ?? 'Unknown artist'}
          </span>
        </span>
        {item.auto && (
          <InfinityIcon
            role="img"
            aria-label="Added by Auto-DJ"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        )}
        {transcodeLabel && (
          <ArrowRightLeft
            role="img"
            aria-label={transcodeLabel}
            className="size-3.5 shrink-0 text-primary"
            data-testid="transcode-icon"
          >
            <title>{transcodeLabel}</title>
          </ArrowRightLeft>
        )}
        <span className="font-mono text-[12px] text-muted-foreground">{formatDuration(t.duration)}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Remove ${title(item)} from the queue`}
        onClick={() => player.remove([item.key])}
      >
        <X aria-hidden="true" />
      </Button>
    </li>
  )
}
