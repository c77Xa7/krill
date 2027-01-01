import { zip } from '../src/test/zip'
import { axe, expect, openSection, PASSWORD, test, USERNAME } from './fixtures'

// M12: the web app as the Windows app sees it. Tauri is faked in the page: its commands are
// recorded, and "Credential Manager" is kept in sessionStorage so it survives a reload. The real
// shell (apps/windows) is built and unit-tested in CI only.
test.beforeEach(async ({ page }) => {
  // The apps ask GitHub for the newest release as they open: never the real one.
  await page.route('https://api.github.com/**', (r) => r.fulfill({ json: { tag_name: 'v0.1.0' } }))
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const calls: [string, unknown][] = []
    w.__calls = calls
    w.isTauri = true
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        calls.push([cmd, args])
        switch (cmd) {
          case 'get_session':
            return JSON.parse(sessionStorage.getItem('fake.credman') ?? '{"serverUrl":null,"token":null}')
          case 'set_session': {
            const s = args.session as { serverUrl: string | null; token: string | null }
            if (s.token)
              sessionStorage.setItem(
                'fake.credman',
                JSON.stringify({ serverUrl: s.serverUrl, token: s.token }),
              )
            else sessionStorage.removeItem('fake.credman')
            return null
          }
          case 'cast_start':
            return [{ type: 'devices', devices: [] }]
          case 'audio_devices':
            return [{ id: 'dac', name: 'My DAC' }]
          case 'plugin:app|version':
            return '0.1.0'
          case 'plugin:autostart|is_enabled':
            return sessionStorage.getItem('fake.autostart') === 'on'
          case 'plugin:autostart|enable':
            sessionStorage.setItem('fake.autostart', 'on')
            return null
          case 'plugin:autostart|disable':
            sessionStorage.removeItem('fake.autostart')
            return null
          default:
            return null
        }
      },
    }
  })
})

const calls = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __calls: [string, unknown][] }).__calls.map(([c]) => c))

test('connects over HTTP after the warning, keeps a device token and signs out', async ({
  page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/')
  // The app's own page is local; the server it reaches over http:// is what gets the warning.
  const address = page.getByLabel('Server address')
  await expect(address).toHaveValue('')
  await address.fill(new URL(page.url()).origin)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('alert')).toContainText('Insecure connection.')
  expect(await axe(page)).toEqual([])
  await page.getByRole('button', { name: 'Connect anyway over HTTP' }).click()

  await page.getByLabel('Username').fill(USERNAME)
  await page.getByRole('textbox', { name: 'Password or PIN' }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: 'Insecure connection.' })).toBeVisible()

  // The session became a device token named for Windows, kept outside the web view.
  const devices = await (await request.get('/api/auth/device-tokens', { headers: auth })).json()
  expect(devices.map((d: { name: string }) => d.name)).toContain('Krill for Windows')
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fake.credman') ?? 'null'))
  expect(saved.serverUrl).toBe(new URL(page.url()).origin)
  expect(saved.token).toBeTruthy()
  expect(await page.evaluate(() => localStorage.getItem('krill.token'))).toBeNull()

  // Started again: signed in from "Credential Manager".
  await page.reload()
  await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible()

  // Settings → Windows app.
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Apps and Services' }).click()
  await openSection(page, 'Windows App')
  const section = page.getByRole('dialog', { name: 'Apps and Services' })
  await section.getByLabel('Start with Windows').check()
  await expect(section.getByLabel('Start with Windows')).toBeChecked()
  await section.getByLabel('Minimise to the notification area').check()
  expect(await calls(page)).toEqual(
    expect.arrayContaining(['plugin:autostart|enable', 'set_minimise_to_tray']),
  )
  const last = await page.evaluate(() =>
    (window as unknown as { __calls: [string, { enabled?: boolean }][] }).__calls
      .filter(([c]) => c === 'set_minimise_to_tray')
      .at(-1),
  )
  expect(last?.[1].enabled).toBe(true)
  expect(await axe(page)).toEqual([])

  // Signing out revokes the device token and clears the stored one.
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByLabel('Username')).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('fake.credman'))).toBeNull()
  const after = await (await request.get('/api/auth/device-tokens', { headers: auth })).json()
  expect(after.map((d: { name: string }) => d.name)).not.toContain('Krill for Windows')
})

// Decision 242: the app's own player in Rust, here only the orders it gets.
test('plays through the chosen output while exclusive output is on', async ({ page, token, baseURL }) => {
  await page.addInitScript(
    ([url, tok]) => sessionStorage.setItem('fake.credman', JSON.stringify({ serverUrl: url, token: tok })),
    [baseURL, token],
  )
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Playback and Streaming' }).click()
  await openSection(page, 'Playback')
  const section = page.getByRole('dialog', { name: 'Playback and Streaming' })
  await section.getByRole('checkbox', { name: /^Exclusive output/ }).check()
  await section.getByLabel('Output', { exact: true }).selectOption('My DAC')
  await expect(section.getByText('The device is in use only while music plays.')).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.goto('/tracks')
  await page.getByRole('row').nth(3).dblclick()
  const load = () =>
    page.evaluate(
      () =>
        (window as unknown as { __calls: [string, unknown][] }).__calls.find(
          ([c]) => c === 'audio_load',
        )?.[1] ?? null,
    )
  await expect.poll(load).toMatchObject({ device: 'dac', start: 0, play: true })
  const { source } = (await load()) as { source: { url: string } }
  expect(source.url.startsWith(`${baseURL}/api/`)).toBe(true)
  // It comes to the app's player in the same words as to a browser.
  expect((await page.request.get(source.url)).status()).toBe(200)
})

test('on Linux it calls itself Krill for Linux', async ({ page, token, baseURL }) => {
  await page.addInitScript(
    ([url, tok]) => {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15',
      })
      sessionStorage.setItem('fake.credman', JSON.stringify({ serverUrl: url, token: tok }))
    },
    [baseURL, token],
  )
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Apps and Services' }).click()
  await openSection(page, 'Linux App')
  const section = page.getByRole('dialog', { name: 'Apps and Services' })
  await expect(section.getByLabel('Start when you sign in')).toBeVisible()
  await expect(section).not.toContainText('Start with Windows')
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Version History' }).click()
  await openSection(page, 'Updates')
  await expect(page.getByRole('dialog', { name: 'Version History' })).toContainText('Krill for Linux 0.1.0')
})

// Decision 210: the apps without a server. Nothing may be asked of a Krill server then.
test('goes on without a server, then brings its stations along to one', async ({ page, request, token }) => {
  const asked: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) asked.push(r.url())
  })
  await page.route('https://itunes.apple.com/**', (r) =>
    r.fulfill({
      json: {
        feed: {
          entry: {
            'im:name': { label: 'Night Bus' },
            'im:artist': { label: 'Wren Saito' },
            'im:releaseDate': { label: `${new Date().toISOString().slice(0, 10)}T00:00:00-07:00` },
            id: { label: 'https://music.apple.com/gb/album/1' },
          },
        },
      },
    }),
  )
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'No server?' })).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.getByRole('button', { name: 'Go on without a server' }).click()

  const tabs = page.getByRole('navigation', { name: 'Library views' })
  await expect(tabs.getByRole('link')).toHaveText(['Radio', 'Mixes', 'New Releases'])
  await expect(page.getByRole('heading', { name: 'No stations yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Add station' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a Station' })
  await dialog.getByRole('button', { name: 'Enter a stream address instead' }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Pocket FM')
  await dialog.getByLabel('Stream address').fill('http://stream.example/pocket')
  await dialog.getByRole('button', { name: 'Add station' }).click()
  await expect(page.getByRole('list', { name: 'Stations' })).toContainText('Pocket FM')
  expect(await axe(page)).toEqual([])

  await tabs.getByRole('link', { name: 'New Releases' }).click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('list', { name: 'New Releases' })).toContainText('Night Bus')

  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Connect a server' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Rescan' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'File Management' })).toHaveCount(0)
  expect(await axe(page)).toEqual([])
  // A STATIC backup is read on the device itself (decision 215).
  await page.getByRole('button', { name: 'Import from STATIC' }).click()
  const moved = page.getByRole('dialog', { name: 'Import from STATIC' })
  const station = { id: 'a', nameSource: 'Moved FM', streamUrl: 'http://stream.example/moved' }
  await moved.getByLabel('Backup file (.zip)').setInputFiles({
    name: 'static-backup.zip',
    mimeType: 'application/zip',
    buffer: zip({ 'stations.json': JSON.stringify({ stations: [station] }) }),
  })
  await moved.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(moved.getByText('1 station: 1 added, 0 updated, 0 skipped')).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')
  // An update: GitHub said on opening that there is none, and is asked again by the button.
  await page.route('https://api.github.com/repos/c77Xa7/krill/releases/latest', (r) =>
    r.fulfill({ json: { tag_name: 'v99.0.0' } }),
  )
  await page.getByRole('button', { name: 'Version History' }).click()
  await openSection(page, 'Updates')
  const history = page.getByRole('dialog', { name: 'Version History' })
  await expect(history).toContainText('Krill for Windows 0.1.0')
  await expect(history.getByText('You have the newest version.')).toBeVisible()
  await expect(history.getByRole('checkbox', { name: 'Check for updates when Krill opens' })).toBeChecked()
  await history.getByRole('button', { name: 'Check for updates' }).click()
  await expect(history.getByText('Version 99.0.0 is available.')).toBeVisible()
  await expect(history.getByRole('button', { name: 'Download update' })).toBeVisible()
  expect(await axe(page)).toEqual([])
  // Still so after a restart.
  await page.reload()
  await expect(page.getByRole('link', { name: 'Connect a Server' })).toBeVisible()
  expect(asked).toEqual([])

  await page.getByRole('link', { name: 'Connect a Server' }).click()
  await page.getByLabel('Server address').fill(new URL(page.url()).origin)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Connect anyway over HTTP' }).click()
  await page.getByLabel('Username').fill(USERNAME)
  await page.getByRole('textbox', { name: 'Password or PIN' }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  const offer = page.getByRole('dialog', { name: 'Bring Your Stations and Mixes?' })
  await expect(offer).toContainText('2 stations and 0 mixes')
  await offer.getByRole('button', { name: 'Copy them' }).click()
  await expect(offer).toBeHidden()
  const headers = { Authorization: `Bearer ${token}` }
  const rows = (await (await request.get('/api/radio/stations', { headers })).json()) as {
    id: number
    name: string
  }[]
  const copied = rows.filter((s) => ['Pocket FM', 'Moved FM'].includes(s.name))
  expect(copied).toHaveLength(2)
  for (const s of copied) await request.delete(`/api/radio/stations/${s.id}`, { headers })
})

test('says on opening that there is an update, unless that is off; the licence line is all in sight', async ({
  page,
  token,
  baseURL,
}) => {
  await page.route('https://api.github.com/**', (r) => r.fulfill({ json: { tag_name: 'v99.0.0' } }))
  await page.addInitScript(
    ([url, tok]) => sessionStorage.setItem('fake.credman', JSON.stringify({ serverUrl: url, token: tok })),
    [baseURL, token],
  )
  await page.goto('/settings')
  const notice = page.getByText('Krill for Windows 99.0.0 is available')
  await expect(notice).toBeVisible()
  const line = page.getByText('Krill’s server and web app are open source')
  for (const [width, height] of [
    [1280, 800],
    [1024, 640],
    [900, 600],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await page.mouse.move(width / 3, height / 2)
    await page.mouse.wheel(0, 5000)
    // At the end of the page it lies above the message, whole.
    await expect(async () => {
      const text = await line.boundingBox()
      const message = await page.locator('[data-sonner-toast]').boundingBox()
      expect(text && message && text.y + text.height).toBeLessThan(message?.y ?? 0)
      expect(text && text.x + text.width).toBeLessThanOrEqual(width)
    }).toPass({ timeout: 5000 })
  }
  await page.evaluate(() => localStorage.setItem('krill.checkUpdates', 'false'))
  await page.reload()
  await expect(line).toBeVisible()
  await page.waitForTimeout(1000)
  await expect(notice).toHaveCount(0)
})
