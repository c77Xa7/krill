import { useEffect } from 'react'
import { useNavigate } from 'react-router'

import { KrillPlayer, isNative } from '@/lib/platform'
import { createMemoryValue } from '@/lib/store'
import { toast } from '@/lib/toast'

/** The address of a mix shared to the Android app, until its form closes (mixes-page.tsx). */
export const sharedMix = createMemoryValue<string | null>(null)

/** The first web address in shared text: apps send the link alone, or after a title. */
export function linkIn(text: string): string | null {
  return /https?:\/\/[^\s<>"]+/i.exec(text)?.[0].replace(/[.,;:!?)\]]+$/, '') ?? null
}

/** A mix shared to Krill from SoundCloud, Mixcloud, YouTube or a browser opens in Add a Mix. */
export function useSharedMix() {
  const navigate = useNavigate()
  useEffect(() => {
    if (!isNative()) return
    const handle = KrillPlayer.addListener('shared', ({ text }) => {
      const url = linkIn(text)
      if (!url) return void toast.error('There is no link in what was shared.')
      sharedMix.set(url)
      void navigate('/mixes')
    })
    return () => void handle.then((h) => h.remove())
  }, [navigate])
}
