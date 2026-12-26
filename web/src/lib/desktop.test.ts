import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks'

import { deviceName } from '@/features/auth/api'

import { pageIsHttp, serverUrlStore, tokenStore } from './connection'
import {
  accessEnded,
  accessWatcher,
  autostart,
  desktop,
  isNewer,
  minimiseToTray,
  openExternal,
  openExternalLinks,
  startDesktopSession,
  type DesktopBridge,
} from './desktop'
import { isAppShell, isDesktop } from './platform'

afterEach(() => {
  clearMocks()
  delete (globalThis as { isTauri?: boolean }).isTauri
  minimiseToTray.set(null)
})

describe('isNewer', () => {
  it('compares versions by number', () => {
    expect(isNewer('0.10.0', '0.9.3')).toBe(true)
    expect(isNewer('1.0', '0.99.99')).toBe(true)
    expect(isNewer('0.2.0', '0.2.0')).toBe(false)
    expect(isNewer('0.2', '0.2.0')).toBe(false)
    expect(isNewer('0.1.9', '0.2.0')).toBe(false)
    expect(isNewer('0.3.0-beta', '0.2.0')).toBe(false) // not a plain version: never offered
  })
})

describe('in the Windows app', () => {
  it('is an app shell whose own http page is not the insecure part', () => {
    expect(isDesktop()).toBe(false)
    expect(deviceName()).toBeNull()
    ;(globalThis as { isTauri?: boolean }).isTauri = true
    expect(isDesktop()).toBe(true)
    expect(isAppShell()).toBe(true)
    expect(deviceName()).toBe('Krill for Windows')
    expect(pageIsHttp()).toBe(false) // jsdom's page is http://localhost
  })

  it('loads the device token from Credential Manager and sends every change back', async () => {
    let saved: { serverUrl: string | null; token: string | null } = {
      serverUrl: 'https://krill.test',
      token: 'device-token',
    }
    const tray: boolean[] = []
    const bridge: DesktopBridge = {
      getSession: async () => saved,
      setSession: async (s) => void (saved = { serverUrl: s.serverUrl, token: s.token }),
      setMinimiseToTray: async (on) => void tray.push(on),
      openUrl: async () => undefined,
      accessNeeded: async () => false,
    }
    serverUrlStore.set(null)
    await startDesktopSession(bridge)
    expect(serverUrlStore.get()).toBe('https://krill.test')
    expect(tokenStore.get()).toBe('device-token')
    expect(tray).toEqual([false])

    minimiseToTray.set(true)
    expect(tray).toEqual([false, true])
    tokenStore.set(null) // signed out
    expect(saved).toEqual({ serverUrl: 'https://krill.test', token: null })
  })

  it('calls the Rust commands and plugins by name', async () => {
    mockWindows('main')
    const calls: [string, unknown][] = []
    mockIPC((cmd, args) => {
      calls.push([cmd, args])
      return cmd === 'plugin:autostart|is_enabled' ? true : null
    })
    await desktop.setSession({
      serverUrl: 'https://k.test',
      token: 't',
      access: null,
      prefs: { policy: 'never' },
    })
    await desktop.setMinimiseToTray(true)
    await desktop.openUrl('https://k.test/download/windows.exe')
    expect(await autostart.isEnabled()).toBe(true)
    await autostart.set(false)
    expect(calls.map(([c]) => c)).toEqual([
      'set_session',
      'set_minimise_to_tray',
      'plugin:opener|open_url',
      'plugin:autostart|is_enabled',
      'plugin:autostart|disable',
    ])
    expect(calls[0][1]).toEqual({
      session: { serverUrl: 'https://k.test', token: 't', access: null, prefs: { policy: 'never' } },
    })
  })
})

describe('accessWatcher', () => {
  afterEach(() => {
    accessEnded.set(false)
    serverUrlStore.set(null)
  })

  it('asks once for many failed requests, and says when the Access login has ended', async () => {
    serverUrlStore.set('https://krill.test')
    const needed = vi.fn(async () => true)
    const check = accessWatcher(needed)
    await Promise.all([check(), check(), check()])
    expect(needed).toHaveBeenCalledExactlyOnceWith('https://krill.test')
    expect(accessEnded.get()).toBe(true)
  })

  it('says nothing when the server is only down', async () => {
    serverUrlStore.set('https://krill.test')
    await accessWatcher(async () => false)()
    expect(accessEnded.get()).toBe(false)
  })
})

describe('openExternal', () => {
  it('opens the default browser from the Windows app, a tab in a browser', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    openExternal('https://last.fm/auth')
    expect(open).toHaveBeenCalledWith('https://last.fm/auth', '_blank', 'noopener')
    open.mockClear()

    const calls: string[] = []
    ;(globalThis as { isTauri?: boolean }).isTauri = true
    mockIPC((cmd) => void calls.push(cmd))
    openExternal('https://last.fm/auth')
    expect(calls).toEqual(['plugin:opener|open_url'])
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })
})

describe('openExternalLinks', () => {
  function click(href: string) {
    const a = document.createElement('a')
    a.href = href
    const span = document.createElement('span')
    a.append(span)
    document.body.append(a)
    const opened: string[] = []
    const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    const listener = (ev: MouseEvent) => openExternalLinks(ev, async (u) => void opened.push(u))
    a.addEventListener('click', listener) // before the app's own document listener
    span.dispatchEvent(e)
    a.remove()
    return { opened, prevented: e.defaultPrevented }
  }

  it('opens other sites in the browser and leaves the app’s own links alone', () => {
    expect(click('https://krill.test/download')).toEqual({
      opened: ['https://krill.test/download'],
      prevented: true,
    })
    expect(click('/settings')).toEqual({ opened: [], prevented: false })
    expect(click('mailto:someone@example.com')).toEqual({ opened: [], prevented: false })
  })
})
