import { serverUrlStore, tokenStore } from './connection'
import { getUserSettings, putUserSetting, savedSettings } from './user-settings'

it('keeps the settings on the device for the next start, until sign-out', async () => {
  serverUrlStore.set('https://krill.test')
  tokenStore.set('t')
  const server = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ 'ui.hidden_tabs': ['/radio'] }))
  await getUserSettings()
  expect(savedSettings.get()).toEqual({ 'ui.hidden_tabs': ['/radio'] })
  await putUserSetting('ui.tab_order', ['/tracks'])
  expect(savedSettings.get()).toEqual({ 'ui.hidden_tabs': ['/radio'], 'ui.tab_order': ['/tracks'] })
  server.mockRestore()

  tokenStore.set(null)
  expect(savedSettings.get()).toBeNull()
})

it('saves quick changes to one setting in order, and only the newest of those waiting', async () => {
  serverUrlStore.set('https://order.krill.test')
  const bodies: unknown[] = []
  const answers: (() => void)[] = []
  vi.stubGlobal('fetch', async (r: Request) => {
    bodies.push(((await r.json()) as { value: unknown }).value)
    await new Promise<void>((done) => answers.push(done))
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  })
  const saves = [1, 2, 3].map((v) => putUserSetting('ui.test', v))
  await vi.waitFor(() => expect(bodies).toEqual([1]))
  answers[0]()
  await vi.waitFor(() => expect(bodies).toEqual([1, 3]))
  answers[1]()
  await Promise.all(saves)
  void putUserSetting('ui.test', 4)
  await vi.waitFor(() => expect(bodies).toEqual([1, 3, 4]))
  vi.unstubAllGlobals()
})
