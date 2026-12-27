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

it('keeps a change made while an older answer is on its way', async () => {
  serverUrlStore.set('https://late.krill.test')
  const answers: (() => void)[] = []
  vi.stubGlobal('fetch', async (r: Request) => {
    if (r.method === 'PUT') return Response.json({})
    await new Promise<void>((done) => answers.push(done))
    return Response.json({ 'ui.star': 'old', 'ui.other': 1 })
  })
  const load = getUserSettings()
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  await putUserSetting('ui.star', 'new')
  answers[0]()
  expect(await load).toMatchObject({ 'ui.star': 'new', 'ui.other': 1 })
  // The next answer is newer than the change, so it counts.
  const next = getUserSettings()
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[1]()
  expect(await next).toMatchObject({ 'ui.star': 'old', 'ui.other': 1 })
  vi.unstubAllGlobals()
})
