import type { Page } from '@playwright/test'

import { axe, expect, openSection, openView, test } from './fixtures'

type Album = { id: number; title: string; track_count: number }
/** What the test cannot go on without. */
function need<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Missing from the page or the test library')
  return value
}
type Row = { id: number; file_name: string; album_id: number; format: string }

test('an album downloads as a ZIP from its menu', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const { items } = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
  const album = need((items as Album[]).find((a) => a.track_count >= 3 && /^[\w ]+$/.test(a.title)))
  await page.goto(`/albums/${album.id}`)
  await page.getByRole('button', { name: 'More album actions' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download as ZIP' }).click()
  expect((await download).suggestedFilename()).toBe(`${album.title}.zip`)
  await expect(page.getByText(/^Downloading “.*\.zip” \(/)).toBeVisible()
})

/** The page as the Android app runs it: a stand-in for the Kotlin plugin, with one album on the
 * phone, and a status bar and gesture bar the page must stay clear of. */
async function asAndroid(page: Page, baseURL: string, token: string, rows: Row[], album: Album) {
  await page.addInitScript(
    ([serverUrl, tok, tracks, a]) => {
      const calls: [string, unknown][] = []
      const answers: Record<string, unknown> = {
        getSession: { serverUrl, token: tok },
        getNetwork: { online: true, metered: false },
        getPending: { count: 0 },
        getCast: { state: 'no-devices', device: null },
        localSource: { source: null },
        getDownloads: {
          tracks: tracks.map((t) => ({ ...t, state: 'done', progress: 100, bytes: 1e6, label: 'Original' })),
          collections: [
            { kind: 'album', id: a.id, title: a.title, subtitle: null, tracks: tracks.map((t) => t.id) },
          ],
          bytes: 1e6 * tracks.length,
          freeBytes: 5e9,
          wifiOnly: true,
          waitingForNetwork: false,
        },
        addListener: null,
      }
      // What Capacitor's native bridge puts on the page.
      const methods = [
        ...Object.keys(answers),
        'setSession',
        'setWifiOnly',
        'saveFile',
        'setVolume',
        'setEqualizer',
        'setStyle',
      ]
      const listed = methods.map((name) => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' }))
      Object.assign(window, {
        pluginCalls: calls,
        androidBridge: {},
        Capacitor: {
          PluginHeaders: ['KrillPlayer', 'SystemBars'].map((name) => ({ name, methods: listed })),
          nativePromise: async (_: string, method: string, options: unknown) => {
            calls.push([method, options])
            return answers[method]
          },
          nativeCallback: async () => '1',
        },
      })
      localStorage.setItem('krill.serverUrl', JSON.stringify(serverUrl))
    },
    [baseURL, token, rows, album] as const,
  )
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: SAFE_TOP, bottom: 24 } })
}
const SAFE_TOP = 40

test.describe('the Android app', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('a handle at the right edge goes through a long list', async ({ page, baseURL, request, token }) => {
    const auth = { Authorization: `Bearer ${token}` }
    const { items } = await (await request.get('/api/albums?limit=1', { headers: auth })).json()
    await asAndroid(page, need(baseURL), token, [], (items as Album[])[0])
    for (const path of ['/tracks', '/albums']) {
      await page.goto(path)
      const inner = path === '/tracks'
      if (inner) await expect(page.getByTestId('tracks-scroll').getByRole('row').nth(3)).toBeVisible()
      else {
        await openView(page, 'Grid options')
        await page.getByRole('radio', { name: '1', exact: true }).click()
        await page.keyboard.press('Escape')
        await page.waitForTimeout(400)
      }
      const at = () =>
        page.evaluate((inner) => {
          const el = inner
            ? (document.querySelector('[data-testid=tracks-scroll]') as Element)
            : (document.scrollingElement as Element)
          return el.scrollTop / (el.scrollHeight - el.clientHeight)
        }, inner)
      const handle = page.getByTestId('fast-scroll')
      await expect(handle).toHaveCSS('opacity', '0')
      await page.mouse.move(200, 500)
      // Again until it moves: a sheet that is still closing swallows the wheel.
      await expect(async () => {
        await page.mouse.wheel(0, 100)
        await expect(handle).toHaveCSS('opacity', '1', { timeout: 600 })
      }).toPass()
      const box = await handle.boundingBox()
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeGreaterThan(385)
      await page.mouse.move(380, (box?.y ?? 0) + 28)
      await page.mouse.down()
      await page.mouse.move(380, 460, { steps: 4 })
      await expect.poll(at).toBeGreaterThan(0.3)
      await page.screenshot({ path: `test-results/screens/fast-scroll${inner ? '' : '-page'}.png` })
      await page.mouse.move(380, 840, { steps: 4 })
      await expect.poll(at).toBeGreaterThan(0.98)
      await page.mouse.up()
      await expect(handle).toHaveCSS('opacity', '0')
    }
  })

  test('downloaded albums: tick, filter, menu and settings', async ({ page, baseURL, request, token }) => {
    const auth = { Authorization: `Bearer ${token}` }
    const { items } = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
    const album = need((items as Album[]).find((a) => a.track_count >= 3 && /^[\w ]+$/.test(a.title)))
    const { tracks } = await (await request.get(`/api/albums/${album.id}`, { headers: auth })).json()
    page.setDefaultTimeout(8000)
    await asAndroid(page, need(baseURL), token, tracks, album)

    await page.goto('/albums')
    const grid = page.getByRole('list', { name: 'Albums' })
    const tile = grid.getByRole('listitem').filter({ hasText: 'Downloaded' })
    await expect(tile).toHaveCount(1)
    await expect(tile).toContainText(album.title)

    // The filters open over a dimmed page that does not move, clear of the status bar.
    // Not by role: an open menu hides the page from screen readers.
    const top = async () => need(await page.locator('ul[aria-label="Albums"]').boundingBox()).y
    const dim = () => page.evaluate(() => getComputedStyle(document.body, '::after').opacity)
    const before = await top()
    expect(await dim()).toBe('0')
    await openView(page, 'Filter')
    const only = page.getByRole('checkbox', { name: 'Downloads only' })
    await expect(only).toBeVisible()
    await expect.poll(dim).toBe('1')
    expect(await top()).toBe(before)
    await page.screenshot({ path: 'test-results/screens/android-filter.png' })
    await only.check()
    // The longest list there is stays under the status bar.
    await page.getByRole('combobox', { name: 'Field' }).first().click()
    await page.waitForTimeout(600)
    const list = await page
      .getByRole('option', { name: 'Artist', exact: true })
      .first()
      .evaluate((o) => {
        const s = getComputedStyle(o.closest('select') ?? o, '::picker(select)')
        return parseFloat(s.height)
      })
    expect(list).toBeLessThan(844 - SAFE_TOP)
    await page.screenshot({ path: 'test-results/screens/android-select.png' })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(grid.getByRole('listitem')).toHaveCount(1)
    await expect(tile).toHaveCount(1)
    await expect.poll(dim).toBe('0')
    expect(await axe(page)).toEqual([])

    // Menus too (they lock scrolling, which once moved the page).
    const y = await top()
    await tile.getByRole('link').click({ button: 'right' })
    await expect.poll(dim).toBe('1')
    expect(await top()).toBe(y)
    await page.screenshot({ path: 'test-results/screens/android-menu.png' })
    await page.getByRole('menuitem', { name: 'Download', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: 'Download to app…' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'Download as ZIP' }).click()
    await expect(page.getByText('It goes to the phone’s Downloads folder.')).toBeVisible()
    await page.screenshot({ path: 'test-results/screens/android-toast.png' })
    const saved = await page.evaluate(
      () =>
        (window as unknown as { pluginCalls: [string, unknown][] }).pluginCalls.find(
          (c) => c[0] === 'saveFile',
        )?.[1],
    )
    expect(saved).toEqual({ url: expect.stringContaining('/api/zip/'), name: `${album.title}.zip` })

    await page.goto('/settings')
    await expect(page.getByRole('link', { name: 'Downloads', exact: true })).toHaveAttribute(
      'href',
      '/downloads',
    )
    await page.screenshot({ path: 'test-results/screens/android-settings.png' })

    // Google Play limits links to payments outside it (decision 221).
    await expect(page.getByRole('link', { name: 'Privacy policy' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Donate on Ko-fi' })).toHaveCount(0)

    // Updates come from Google Play alone (decision 216).
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Version History' }).click()
    await openSection(page, 'Updates')
    const history = page.getByRole('dialog', { name: 'Version History' })
    await expect(history.getByRole('button', { name: 'Check on Google Play' })).toBeVisible()
    await expect(history.getByRole('button', { name: 'Check for updates' })).toHaveCount(0)

    await page.goto(`/albums/${album.id}`)
    const cover = need(
      await page.getByRole('complementary', { name: 'Album' }).locator('div').nth(1).boundingBox(),
    )
    expect(Math.abs(cover.x + cover.width / 2 - 195)).toBeLessThan(2)
    await page.screenshot({ path: 'test-results/screens/android-album.png', fullPage: true })
    expect(await axe(page)).toEqual([])
  })

  test('the bottom bar can show icons only', async ({ page, baseURL, request, token }) => {
    const auth = { Authorization: `Bearer ${token}` }
    await page.setViewportSize({ width: 360, height: 780 }) // a small phone
    await asAndroid(page, need(baseURL), token, [], { id: 0, title: '', track_count: 0 })
    try {
      await page.goto('/settings#library-tabs')
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/ui.tab_icons_only') && r.request().method() === 'PUT',
      )
      await page.getByRole('radio', { name: 'Icons only' }).click()
      await saved // the page load below would drop the request
      await page.screenshot({ path: 'test-results/screens/android-settings-tabs.png' })
      await page.goto('/albums')
      const tab = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Albums' })
      await expect(tab).toBeVisible()
      await expect(tab).toHaveText('')
      await openView(page, 'Grid options')
      await page.getByRole('button', { name: 'Show on each album' }).click()
      await page
        .getByRole('radiogroup', { name: 'Year', exact: true })
        .getByRole('radio', { name: 'Pill' })
        .click()
      await page
        .getByRole('radiogroup', { name: 'Pill size' })
        .getByRole('radio', { name: 'L', exact: true })
        .click()
      await page.getByRole('combobox', { name: 'Year pill colour' }).selectOption('custom')
      await page.getByRole('combobox', { name: 'Year corner' }).selectOption('br')
      await page.waitForTimeout(500)
      // A field and its options take two rows, never three.
      const row = page
        .getByRole('listitem')
        .filter({ has: page.getByRole('radiogroup', { name: 'Year', exact: true }) })
      expect(need(await row.boundingBox()).height).toBeLessThan(100)
      await page.screenshot({ path: 'test-results/screens/android-grid-options.png' })
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      await page.screenshot({ path: 'test-results/screens/android-icons-only.png' })
    } finally {
      await request.delete('/api/me/settings/ui.tab_icons_only', { headers: auth })
    }
  })
})
