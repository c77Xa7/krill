import { Share2 } from 'lucide-react'

import { shareDialog, shareOn } from '@/features/share/api'
import type { Actions } from '@/features/shell/item-actions'

/** The album menu's "Share link…" item, only while album share links are on. */
export function shareActions(a: { id: number; title: string }): Actions {
  if (!shareOn.get()) return {}
  return {
    share: [
      {
        label: 'Share link…',
        Icon: Share2,
        onSelect: () => shareDialog.set({ albumId: a.id, title: a.title }),
      },
    ],
  }
}
