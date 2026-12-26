import { createMemoryValue } from '@/lib/store'

/** What a page shows beside krill in the phone's top row (Tracks: how many there are). The page's
 * own heading says it too, so it is for the eye only. */
export const topBarNote = createMemoryValue<string | null>(null)
