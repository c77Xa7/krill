/**
 * The Windows and Linux apps (M12): Tauri around this same web app, which plays through the web player.
 * In a browser `isDesktop()` is false and nothing here is called. The Rust side is
 * `apps/windows/src-tauri/src/lib.rs`.
 */
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'

import { serverUrlStore, watchNoAnswer } from './connection'
import { isDesktop, memoryStorage } from './platform'
import { syncSession, type SessionStore } from './native-session'
import { createStoredValue } from './store'

export interface DesktopBridge extends SessionStore {
  setMinimiseToTray(enabled: boolean): Promise<void>
  openUrl(url: string): Promise<void>
  /** Whether the server's address now leads to a Cloudflare Access login. */
  accessNeeded(url: string): Promise<boolean>
}

/** The Tauri commands. The token goes to Windows Credential Manager or the Linux keyring (session.rs). */
export const desktop: DesktopBridge = {
  getSession: () => invoke('get_session'),
  setSession: (session) => invoke('set_session', { session }),
  setMinimiseToTray: (enabled) => invoke('set_minimise_to_tray', { enabled }),
  openUrl: (url) => invoke('plugin:opener|open_url', { url }),
  accessNeeded: (url) => invoke('access_needed', { url }),
}

/** A Cloudflare Access login in the default browser (access.rs, which keeps and sends the pass). */
export const accessLogin = {
  /** False: cancelled. Rejects with a message to show. */
  start: (url: string) => invoke<boolean>('access_login', { url }),
  cancel: () => invoke('access_cancel'),
}

/** The saved server's Access login has ended (or was never done), so nothing reaches it. */
export const accessEnded = createStoredValue<boolean>('krill.accessEnded', false, memoryStorage())

const ASK_AGAIN_MS = 10_000

/** A request got no answer: is that Access? Asked once in a while, however many requests fail. */
export function accessWatcher(needed: DesktopBridge['accessNeeded']) {
  let last = -Infinity
  return async () => {
    const url = serverUrlStore.get()
    if (!url || accessEnded.get() || performance.now() - last < ASK_AGAIN_MS) return
    last = performance.now()
    if ((await needed(url).catch(() => false)) && serverUrlStore.get() === url) accessEnded.set(true)
  }
}

/** Settings → Windows app: "Start with Windows" (the autostart plugin: a Run registry entry, or a file
 * in ~/.config/autostart). */
export const autostart = {
  isEnabled: () => invoke<boolean>('plugin:autostart|is_enabled'),
  set: (on: boolean) => invoke(on ? 'plugin:autostart|enable' : 'plugin:autostart|disable'),
}

export const appVersion = getVersion

/** Settings → Windows app: hide to the notification area when minimised. Off by default. */
export const minimiseToTray = createStoredValue<boolean>('krill.desktop.minimiseToTray', false)

/** Open another site from code: the app would show a window of its own for `window.open`. */
export function openExternal(url: string) {
  if (isDesktop()) void desktop.openUrl(url).catch(() => undefined)
  else window.open(url, '_blank', 'noopener')
}

/** Links to other sites (and the server's download page) open in the default browser instead of
 * replacing the app in its window. */
export function openExternalLinks(e: MouseEvent, open: (url: string) => Promise<void>) {
  if (e.defaultPrevented || e.button !== 0) return
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null
  if (!(a instanceof HTMLAnchorElement)) return
  const url = new URL(a.href, window.location.href)
  if (url.origin === window.location.origin || !/^https?:$/.test(url.protocol)) return
  e.preventDefault()
  void open(url.href).catch(() => undefined)
}

/** Load the device token from Credential Manager before the first render, then keep it, the
 * tray setting and link handling in step (T12.1, T12.2). */
export async function startDesktopSession(bridge: DesktopBridge = desktop): Promise<void> {
  await syncSession(bridge)
  const check = accessWatcher(bridge.accessNeeded)
  watchNoAnswer(() => void check())
  serverUrlStore.subscribe(() => accessEnded.set(false))
  const tray = () => void bridge.setMinimiseToTray(minimiseToTray.get()).catch(() => undefined)
  minimiseToTray.subscribe(tray)
  tray()
  document.addEventListener('click', (e) => openExternalLinks(e, bridge.openUrl))
}

/** "1.10.0" is newer than "1.9.2". Anything that is not a plain version is never newer. */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null)
  const a = parse(candidate)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d) return d > 0
  }
  return false
}
