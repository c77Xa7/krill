import { useEffect } from 'react'

import { getUserSettings, putUserSetting } from '@/lib/user-settings'
import { parseTheme, themeStore, type ThemePrefs } from '@/lib/theme'

const KEY = 'ui.theme'

/** Loads the theme from the user's server settings, then saves local changes back. */
export function useThemeSync() {
  useEffect(() => {
    let fromServer: ThemePrefs | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let ready = false
    let changed = false // before the server answered: the newer choice, so it stays
    void getUserSettings()
      .then((all) => {
        const saved = parseTheme(all[KEY])
        if (saved && !changed) {
          fromServer = saved
          themeStore.set(saved)
        } else {
          // First sign-in anywhere, or changed just now: this device's choice becomes the user's.
          void putUserSetting(KEY, themeStore.get())
        }
      })
      .catch(() => undefined)
      .finally(() => (ready = true))
    const unsubscribe = themeStore.subscribe(() => {
      const current = themeStore.get()
      if (!ready) changed = true
      if (!ready || JSON.stringify(current) === JSON.stringify(fromServer)) return
      clearTimeout(timer)
      timer = setTimeout(() => void putUserSetting(KEY, current).catch(() => undefined), 400)
    })
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [])
}
