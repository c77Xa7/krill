import { useUserSettings } from '@/features/tracks/columns'

export const PLAYER_ACCENT = 'ui.player_accent'

/** Whether the now playing bar is filled with the accent (Settings, Appearance). */
export const usePlayerAccent = () => useUserSettings().data?.[PLAYER_ACCENT] === true
