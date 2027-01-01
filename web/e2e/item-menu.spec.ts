import type { Page } from '@playwright/test'

import { axe, expect, openView, test } from './fixtures'

// Rate… and Go to in the ⋯ menu, copying tags, picking issue flags, Select all, and on phones the
// swipe down that closes an album and the selection bar above the player.

const albums = (page: Page) => page.getByRole('list', { name: 'Albums' }).getByRole('link')

test('an album gets its own stars and the filter finds it', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const { items } = await (await request.get('/api/albums?limit=5', { headers: auth })).json()
  const album = items[0] as { id: number; title: string }
  await page.goto(`/albums/${album.id}`)
  await page.getByRole('button', { name: /^More/ }).first().click()
  await page.getByRole('menuitem', { name: 'Rate…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Rate Album' })
  await expect(dialog.getByRole('button', { name: 'Clear rating' })).toBeDisabled()
  expect(await axe(page)).toEqual([])
  await dialog.getByRole('button', { name: '4 stars', exact: true }).click()
  await expect(page.getByRole('img', { name: 'Rated 4 stars' })).toBeVisible()

  await page.goto('/albums')
  await expect(albums(page).nth(1)).toBeVisible()
  await openView(page, 'Filter')
  await page.getByLabel('Field').last().selectOption({ label: 'Album rating' })
  await expect(page.getByLabel('Value').last()).toHaveValue('80')
  await expect(albums(page)).toHaveCount(1)
  await page.getByLabel('Value').last().selectOption({ label: '★★★★½' })
  await expect(albums(page)).toHaveCount(0)
  await request.put(`/api/albums/${album.id}/rating`, { data: { rating: null }, headers: auth })
})

test('a track’s menu rates it and goes to its artist, album and label', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  const row = page.getByTestId('tracks-scroll').getByRole('row').filter({ hasText: 'Duet in A' })
  const go = async (name: string) => {
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Go to', exact: true }).click()
    await page.getByRole('menuitem', { name }).click()
  }
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rate…' }).click()
  await expect(page.getByRole('dialog', { name: 'Rate Track' })).toBeVisible()
  await page.keyboard.press('Escape')
  await go('Go to artist')
  await expect(page).toHaveURL(/\/artists\/\d+$/)
  await page.goBack()
  await go('Go to album')
  await expect(page).toHaveURL(/\/albums\/\d+$/)
  await page.goBack()
  await go('Go to label') // the test library has no labels
  await expect(page.getByText('This track has no label.')).toBeVisible()
  await page.route(/\/api\/tracks\/\d+$/, async (r) => {
    const res = await r.fetch()
    const json = await res.json()
    await r.fulfill({ response: res, json: { ...json, tags: { ...json.tags, label: ['Tone / Records'] } } })
  })
  await go('Go to label')
  await expect(page).toHaveURL(/\/labels\/Tone%20%2F%20Records$/)
})

test('the album artist comes from the artist, and tags have a copy button', async ({
  signedIn: page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/albums')
  await albums(page).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit tags' }).click()
  await page.getByRole('menuitem', { name: 'Artist as album artist…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Tracks with nothing to copy stay as they are.')
  await expect(dialog.locator('input, select').filter({ visible: true }).first()).toBeVisible()
  await page.keyboard.press('Escape')

  await albums(page).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit tags' }).click()
  await page.getByRole('menuitem', { name: 'Edit album…' }).click()
  const title = dialog.getByRole('combobox', { name: 'Album', exact: true })
  await title.fill('Copied title')
  await dialog.getByRole('button', { name: 'Copy album', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Copy album: copied' })).toBeVisible()
  await expect(title).toBeFocused()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Copied title')
  expect(await axe(page)).toEqual([])
})

test('picked issue flags filter the albums, and Select all takes every one', async ({ signedIn: page }) => {
  const asked: { rules: string[]; fields: string[] }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/api/library/album-flags')) asked.push(r.postDataJSON())
  })
  await page.goto('/albums')
  await expect(albums(page).nth(1)).toBeVisible()
  const total = await albums(page).count()
  await openView(page, 'Filter')
  await page.getByRole('checkbox', { name: 'Issue flags only' }).check()
  // The issues to pick from fold away until asked for.
  await expect(page.getByRole('checkbox', { name: 'No album artist' })).toBeHidden()
  await page.getByRole('button', { name: 'Issues, any' }).click()
  await page.getByRole('checkbox', { name: 'No album artist' }).check()
  await expect.poll(() => asked.at(-1)?.fields).toEqual(['albumartist'])
  expect(asked.at(-1)?.rules).toEqual(['missing_tags'])
  expect(await axe(page)).toEqual([])
  await page.getByRole('checkbox', { name: 'No album artist' }).uncheck()
  await page.getByRole('checkbox', { name: 'Issue flags only' }).uncheck()
  await page.keyboard.press('Escape')

  await expect(albums(page)).toHaveCount(total)
  await albums(page)
    .first()
    .click({ modifiers: ['ControlOrMeta'] })
  const bar = page.getByRole('toolbar', { name: 'Selection' })
  await bar.getByRole('button', { name: 'Select all' }).click()
  await expect(bar).toContainText(`${total} albums selected`)
  await expect(bar.getByRole('button', { name: 'Select all' })).toHaveCount(0)
  await bar.getByRole('button', { name: 'Actions for the selection' }).click()
  await page.getByRole('menuitem', { name: 'Edit tags' }).click()
  await expect(page.getByRole('menuitem', { name: 'Artist as album artist…' })).toBeVisible()
})

// With a mouse a narrow window keeps the desktop's menus. A submenu with no room on either side goes on
// top of its menu, and leaves its parent item in sight, and the menu's icons where it can.
test('a narrow window with a mouse: submenus beside the menu, or on top of it', async ({
  signedIn: page,
}) => {
  const parent = page.getByRole('menuitem', { name: 'Edit tags' })
  const box = async (el: import('@playwright/test').Locator) =>
    (await el.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 }
  for (const [name, width, height, at, beside] of [
    ['beside', 700, 800, 0, true],
    ['on-top', 480, 800, 0, false],
    ['on-top-tight', 390, 800, 0, false],
    ['on-top-low', 390, 480, 2, false],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto('/albums')
    const tile = page.getByRole('list', { name: 'Albums' }).getByRole('link').nth(at)
    await tile.click({ button: 'right' })
    const menu = page.getByRole('menu').first()
    await expect(menu).toBeVisible()
    await expect(menu.locator('[data-sheet-grip]')).toHaveCount(0)
    await page.waitForTimeout(700)
    await parent.hover()
    const sub = page.getByRole('menu', { name: 'Edit tags' })
    await expect(sub.getByRole('menuitem').first()).toBeVisible()
    await page.waitForTimeout(700) // the rows have slid in
    await page.screenshot({ path: `test-results/screens/submenu-${name}.png` })
    const [m, s, p] = [await box(menu), await box(sub), await box(parent)]
    expect(s.x).toBeGreaterThanOrEqual(0)
    expect(s.x + s.width).toBeLessThanOrEqual(width)
    expect(s.y).toBeGreaterThanOrEqual(0)
    expect(s.y + s.height).toBeLessThanOrEqual(height)
    if (beside) expect(s.x >= m.x + m.width - 12 || s.x + s.width <= m.x + 12).toBe(true)
    else {
      expect(s.x).toBeLessThan(m.x + m.width / 2)
      if (width === 480) expect(s.x).toBeGreaterThan(m.x + 24)
      // Not over the item, so a click on it does not press an action.
      expect(s.y >= p.y + p.height - 1 || s.y + s.height <= p.y + 1).toBe(true)
      await parent.click()
      await expect(sub).toBeVisible()
      // Another item of the menu, by its icon, closes the submenu. One it does not cover.
      const other = menu.getByRole('menuitem', { name: s.y < p.y ? 'Download as ZIP' : 'Add to playlist…' })
      const o = await box(other)
      await page.mouse.move(o.x + 12, o.y + o.height / 2, { steps: 8 })
      await expect(sub).toBeHidden()
      await parent.hover()
    }
    await sub.getByRole('menuitem', { name: /^Edit album/ }).click()
    await expect(page.getByRole('dialog', { name: 'Edit Album' })).toBeVisible()
  }
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('an album closes by pulling its cover down', async ({ signedIn: page }) => {
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 190, y }] })
    const drag = async (from: number, to: number) => {
      await touch('touchStart', from)
      for (let i = 1; i <= 12; i++) {
        await touch('touchMove', from + ((to - from) * i) / 12)
        await page.waitForTimeout(16)
      }
      await page.waitForTimeout(120) // held still: no flick
    }
    await page.goto('/albums')
    await albums(page).first().tap()
    await expect(page).toHaveURL(/\/albums\/\d+$/)
    const cover = page.locator('[data-hero]')
    await expect(cover).toBeVisible()
    await page.waitForTimeout(600)
    const home = await cover.boundingBox()
    if (!home) throw new Error('no cover')
    const y = home.y + home.height / 2
    const heading = page.getByRole('heading', { level: 1 }).first()
    const opacity = () =>
      heading.evaluate((el) => {
        let o = 1
        for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
        return o
      })

    // A short pull springs back.
    await drag(y, y + 90)
    const pulled = await cover.boundingBox()
    expect(pulled?.width).toBeLessThan(home.width)
    expect(pulled?.y).toBeGreaterThan(home.y)
    expect(await opacity()).toBeLessThan(1)
    await touch('touchEnd')
    await expect.poll(async () => (await cover.boundingBox())?.y).toBeCloseTo(home.y, 0)
    await expect.poll(opacity).toBe(1)
    await expect(page).toHaveURL(/\/albums\/\d+$/)

    // A long one goes back to the grid.
    await drag(y, y + 300)
    await page.screenshot({ path: 'test-results/screens/mobile-album-pull.png' })
    await touch('touchEnd')
    await expect(page).toHaveURL(/\/albums$/)
    await expect(albums(page).first()).toBeVisible()
    await expect(page.locator('[data-page]')).toHaveCount(1)
  })

  test('the selection bar stays above the player when the gesture bar gets its room late', async ({
    signedIn: page,
  }) => {
    const cdp = await page.context().newCDPSession(page)
    await page.goto('/albums')
    await albums(page).first().tap()
    await page.getByRole('table', { name: 'Tracks' }).getByRole('row').nth(1).tap()
    await expect(page.getByRole('region', { name: 'Player' })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(/\/albums$/)
    await page.waitForTimeout(500)
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 48 } })
    const at = await albums(page).first().boundingBox()
    if (!at) throw new Error('no album')
    const point = { x: at.x + at.width / 2, y: at.y + at.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForTimeout(850)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const bar = page.getByRole('toolbar', { name: 'Selection' })
    await expect(bar).toBeVisible()
    await page.screenshot({ path: 'test-results/screens/mobile-selection-player.png' })
    const bottom = await bar.evaluate((el) => el.getBoundingClientRect().bottom)
    const player = await page
      .getByRole('region', { name: 'Player' })
      .evaluate((el) => el.getBoundingClientRect().top)
    expect(bottom).toBeLessThanOrEqual(player)
  })
})
