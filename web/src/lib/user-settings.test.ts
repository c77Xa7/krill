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
