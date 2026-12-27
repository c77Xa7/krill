import { Combine, FileAudio, FolderTree, Image, ListChecks, PencilLine, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { downloadActions } from '@/features/downloads/actions'
import type { Target } from '@/features/plans/api'
import { planDialog } from '@/features/plans/store'
import { MoreMenu, type Actions } from '@/features/shell/item-actions'
import { usePhoneLayout } from '@/lib/phone'
import { mayDelete, mayEdit } from '@/lib/profile'

export const SELECTION_ACTIONS = [
  { kind: 'batch', text: 'Edit tags…', Icon: PencilLine },
  { kind: 'art', text: 'Cover art…', Icon: Image },
  { kind: 'organise', text: 'Organise…', Icon: FolderTree },
  { kind: 'convert', text: 'Convert…', Icon: FileAudio },
  { kind: 'delete', text: 'Delete…', Icon: Trash2 },
] as const

/** What can be done with a selection (several albums or tracks): each opens a plan to review.
 * Phones have the PhoneSelectionBar with the same menu as the items instead. */
export function SelectionBar({
  target,
  count,
  label,
  actions,
  onMerge,
  onAll,
  onClear,
}: {
  target: Target
  /** "3 albums" */
  count: string
  /** For the dialogs: "3 selected albums" */
  label: string
  /** The selection's menu. */
  actions: () => Actions
  /** Makes one album of the selected albums. */
  onMerge?: () => void
  /** Selects everything the page's filters match; left out when it all is. */
  onAll?: () => void
  onClear: () => void
}) {
  if (usePhoneLayout())
    return <PhoneSelectionBar count={count} actions={actions} onAll={onAll} onClear={onClear} />
  const plans = SELECTION_ACTIONS.filter((a) => (a.kind === 'delete' ? mayDelete() : mayEdit()))
  const plan = ({ kind, text, Icon }: (typeof SELECTION_ACTIONS)[number]) => (
    <Button key={kind} variant="outline" size="sm" onClick={() => planDialog.open({ kind, target, label })}>
      <Icon aria-hidden="true" /> {text}
    </Button>
  )
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      className="flex flex-wrap items-center gap-2 border-b-2 border-outline bg-surface-raised px-6 py-2"
    >
      <span className="mr-1 text-[13px] font-semibold" role="status">
        {count} selected
      </span>
      {onAll && (
        <Button variant="outline" size="sm" onClick={onAll}>
          <ListChecks aria-hidden="true" /> Select all
        </Button>
      )}
      {onMerge && mayEdit() && (
        <Button variant="outline" size="sm" onClick={onMerge}>
          <Combine aria-hidden="true" /> Merge…
        </Button>
      )}
      {plans.filter((a) => a.kind !== 'delete').map(plan)}
      {downloadActions(count, target).map(({ label: text, Icon, onSelect }) => (
        <Button key={text} variant="outline" size="sm" onClick={onSelect}>
          <Icon aria-hidden="true" /> {text}
        </Button>
      ))}
      {plans.filter((a) => a.kind === 'delete').map(plan)}
      <MoreMenu label="Actions for the selection" actions={actions} />
      <Button variant="ghost" size="sm" onClick={onClear} className="ml-auto">
        <X aria-hidden="true" /> Clear selection
      </Button>
    </div>
  )
}

/** The phone's selection: a card over the page, above the bottom block, while items picked by
 * touch and hold are selected. */
export function PhoneSelectionBar({
  count,
  actions,
  onAll,
  onClear,
}: {
  count: string
  actions: () => Actions
  onAll?: () => void
  onClear: () => void
}) {
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      data-selection-bar=""
      className="panel fixed inset-x-3 bottom-(--phone-bottom,0px) z-30 flex items-center gap-2 px-3 py-2 shadow-hard"
    >
      <span className="mr-auto min-w-0 truncate font-semibold" role="status">
        {count} selected
      </span>
      {onAll && (
        <Button variant="outline" size="icon-sm" aria-label="Select all" onClick={onAll}>
          <ListChecks aria-hidden="true" />
        </Button>
      )}
      <MoreMenu label="Actions for the selection" actions={actions} />
      <Button
        variant="ghost"
        size="icon"
        aria-label="Clear selection"
        data-clear-selection=""
        onClick={onClear}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}
