import { devicePrefs } from '@/features/transcode/api'

import { accessKeyStore, serverUrlStore, tokenStore } from './connection'
import { startNativeSession } from './native-session'
import { profileStore } from './profile'
import { nativeNetwork, type KrillPlayerPlugin, type NativeNetwork, type NativeSession } from './platform'

function fakePlugin(saved: NativeSession, network: NativeNetwork = { online: true, metered: false }) {
  const sent: NativeSession[] = []
  const plugin = {
    addListener: async () => ({ remove: async () => undefined }),
    getNetwork: async () => network,
    getSession: async () => saved,
    setSession: async (s: NativeSession) => void sent.push(s),
  } as unknown as KrillPlayerPlugin
  return { plugin, sent }
}

describe('startNativeSession', () => {
  it('loads the device token from the plugin and sends every change back', async () => {
    const { plugin, sent } = fakePlugin({
      serverUrl: 'https://krill.test',
      token: 'device-token',
      access: { id: 'abc.access', secret: 's3cret' },
      prefs: { policy: 'never' },
    })
    await startNativeSession(plugin)
    expect(serverUrlStore.get()).toBe('https://krill.test')
    expect(tokenStore.get()).toBe('device-token')
    expect(accessKeyStore.get()).toEqual({ id: 'abc.access', secret: 's3cret' })
    expect(JSON.stringify(localStorage)).not.toContain('s3cret') // only in the phone's secure storage

    // Whose token it is, once the server has said so; nobody's from the moment they sign out.
    expect(sent.at(-1)?.profile).toBeNull()
    const me = { id: 7, username: 'kid', is_owner: false, access: 'read' as const, sign_in: 'pin' }
    profileStore.set(me)
    expect(sent.at(-1)?.profile).toBe(7)
    devicePrefs.set({ policy: 'always', format: 'opus', bitrate: 128 })
    tokenStore.set(null) // signed out
    expect(sent.at(-1)).toEqual({
      serverUrl: 'https://krill.test',
      token: null,
      access: { id: 'abc.access', secret: 's3cret' },
      prefs: { policy: 'always', format: 'opus', bitrate: 128 },
      profile: null,
    })
  })

  it('drops a token and key saved for another server', async () => {
    serverUrlStore.set('https://krill.test')
    const { plugin } = fakePlugin({
      serverUrl: 'https://old.test',
      token: 'device-token',
      access: { id: 'abc.access', secret: 's3cret' },
      prefs: { policy: 'never' },
    })
    await startNativeSession(plugin)
    expect(tokenStore.get()).toBeNull()
    expect(accessKeyStore.get()).toBeNull()
  })

  it('is offline only when the server does not answer either', async () => {
    const saved = {
      serverUrl: 'https://krill.test',
      token: 'device-token',
      access: null,
      prefs: { policy: 'never' as const },
    }
    const { plugin } = fakePlugin(saved, { online: false, metered: false })
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await startNativeSession(plugin)
    await vi.waitFor(() => expect(nativeNetwork.get().online).toBe(false))

    fetched.mockImplementation(async () => Response.json({ status: 'ok' }))
    await startNativeSession(plugin)
    await vi.waitFor(() => expect(nativeNetwork.get().online).toBe(true))
    fetched.mockRestore()
  })
})
