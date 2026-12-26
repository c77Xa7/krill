import { createContext } from 'react'

import { createMemoryValue } from '@/lib/store'

/** Phones: the place in the top bar (MobileTopBar) where the page puts its search and view menu. */
export const phoneTools = createMemoryValue<HTMLElement | null>(null)

/** False in a page kept mounted under the one on screen (KeptPages), whose buttons must not be in
 * the top bar too. */
export const PageShown = createContext(true)
