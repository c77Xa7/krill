import { putUserSetting, savedSettings } from '@/lib/user-settings'

/** A column calculated from a track's other tags (decision 239). The pattern is the field's name for
 * the server, which sorts and filters by it: `virtual:{genre} {decade}s`. */
export interface VirtualTag {
  name: string
  pattern: string
}

export const VIRTUAL = 'virtual:'
export const MAX_VIRTUAL = 10
const KEY = 'ui.virtual_tags'

export function parseVirtualTags(v: unknown): VirtualTag[] {
  if (!Array.isArray(v)) return []
  return v
    .filter((t): t is VirtualTag => typeof t?.name === 'string' && typeof t?.pattern === 'string')
    .slice(0, MAX_VIRTUAL)
}

export const getVirtualTags = () => parseVirtualTags(savedSettings.get()?.[KEY])
export const useVirtualTags = () => parseVirtualTags(savedSettings.use()?.[KEY])
export const putVirtualTags = (tags: VirtualTag[]) => putUserSetting(KEY, tags)

export const virtualId = (t: VirtualTag) => VIRTUAL + t.pattern
/** The name of a virtual field; its pattern when the user has removed it since. */
export function virtualLabel(id: string): string {
  const pattern = id.slice(VIRTUAL.length)
  return getVirtualTags().find((t) => t.pattern === pattern)?.name ?? pattern
}
