import { useState } from 'react'

import { useUserSettings } from '@/features/tracks/columns'
import { createStoredValue } from '@/lib/store'

/** Radio's views. 'cards' is the list: what it was called before there was a grid. */
export type RadioView = 'cards' | 'grid' | 'map'
export const RADIO_VIEWS: { value: RadioView; label: string }[] = [
  { value: 'cards', label: 'List' },
  { value: 'grid', label: 'Grid' },
  { value: 'map', label: 'Map' },
]

/** Settings, Library Tabs: the view Radio opens in, or null for the one last used on this device. */
export const RADIO_OPENS_IN = 'ui.radio.opens_in'
export function useRadioOpensIn(): RadioView | null {
  const saved = useUserSettings().data?.[RADIO_OPENS_IN]
  return RADIO_VIEWS.find((v) => v.value === saved)?.value ?? null
}

const lastUsed = createStoredValue<RadioView>('krill.radioView', 'cards')

/** The view to show: one picked on the page holds until the page is left. */
export function useRadioView(): [RadioView, (v: RadioView) => void] {
  const opensIn = useRadioOpensIn()
  const last = lastUsed.use()
  const [picked, setPicked] = useState<RadioView | null>(null)
  return [
    picked ?? opensIn ?? last,
    (v) => {
      setPicked(v)
      lastUsed.set(v)
    },
  ]
}
