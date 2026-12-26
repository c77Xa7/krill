import { useSyncExternalStore } from 'react'

function mediaQuery(text: string) {
  const query = () => window.matchMedia?.(text)
  const matches = () => query()?.matches ?? false
  const subscribe = (on: () => void) => {
    const q = query()
    q?.addEventListener('change', on)
    return () => q?.removeEventListener('change', on)
  }
  return { matches, use: () => useSyncExternalStore(subscribe, matches) }
}

// The phone layout (DESIGN.md 3) is everything under Tailwind's lg breakpoint, as in AppShell.
const layout = mediaQuery('(max-width: 63.98rem)')
/** Whether the phone layout is showing now (no context panel, tabs in the bottom nav). */
export const isPhoneLayout = layout.matches
/** `isPhoneLayout`, updating when the window crosses the breakpoint. */
export const usePhoneLayout = layout.use

/** Whether popovers and menus are bottom sheets (under md, components/ui/phone-sheet.ts). */
export const usePhoneSheets = mediaQuery('(width < 48rem)').use
/** The same for menus, except with a mouse: a narrow browser window keeps the desktop's menus. */
export const useMenuSheets = mediaQuery('(width < 48rem) and (not ((hover: hover) and (pointer: fine)))').use
