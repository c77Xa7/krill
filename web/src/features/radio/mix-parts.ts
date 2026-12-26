import { toast } from '@/lib/toast'

import type { Corner, FieldStyle } from '@/features/browse/cover-grid'

/** "12 Mar 2026" from an ISO date or date-time. */
export const day = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })

/** A small plain pill in a corner of the cover. */
export const pill = (corner: Corner): FieldStyle => ({
  place: 'pill',
  corner,
  bold: false,
  italic: false,
  font: 's',
})

export async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url)
    toast.success('Link copied')
  } catch {
    toast.error('Couldn’t copy the link')
  }
}
