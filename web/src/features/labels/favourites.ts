import { useQueryClient } from '@tanstack/react-query'

import { pictureKey } from '@/features/pictures/picture'
import { useUserSettings } from '@/features/tracks/columns'
import { toast } from '@/lib/toast'
import { putUserSetting } from '@/lib/user-settings'

const KEY = 'ui.label_favourites'

/** The user's favourite labels, by the server's name key: a label is only a tag value, so they
 * are kept as a list in the user's settings. */
export function useLabelFavourites() {
  const qc = useQueryClient()
  const stored = useUserSettings().data?.[KEY]
  const keys = new Set(Array.isArray(stored) ? stored.filter((k) => typeof k === 'string') : [])
  return {
    has: (name: string) => keys.has(pictureKey(name)),
    async set(names: string[], on: boolean) {
      const next = new Set(keys)
      for (const n of names) next[on ? 'add' : 'delete'](pictureKey(n))
      qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [KEY]: [...next] }))
      try {
        await putUserSetting(KEY, [...next])
      } catch (e) {
        toast.error((e as Error).message)
        void qc.invalidateQueries({ queryKey: ['user-settings'] })
      }
    },
  }
}
