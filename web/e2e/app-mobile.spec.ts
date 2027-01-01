import { axe, chooseModel, expect, openView, test } from './fixtures'

// M11: the phone layout (DESIGN.md 3), as in the Android app: bottom navigation, mini player,
// now playing with a thick seek bar, queue and lyrics sheets, and the assistant as a bottom sheet
// with the same review and approval flow (T11.2, T11.6).
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const TEST_KEY = 'sk-or-e2e-0123456789abcdef' // the mock OpenRouter's throwaway test key

test('phone layout: bottom navigation, mini player, now playing and its sheets', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/albums')
  // The bottom nav lists the library tabs; the mini player joins it only while something plays.
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav.getByRole('link', { name: 'Albums' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: 'Playlists' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'New Releases' })).toBeVisible()
  await expect(page.getByRole('contentinfo', { name: 'Player' })).toBeHidden() // the desktop bar
  const mini = page.getByRole('region', { name: 'Player' })
  await expect(mini).toBeHidden()
  expect(await axe(page)).toEqual([])

  const albums = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
  const album = albums.items.find((a: { track_count: number }) => a.track_count >= 3)
  await page.goto(`/albums/${album.id}`)
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Play “/ })
    .click()
  await expect(mini.getByRole('button', { name: 'Pause' })).toBeVisible()
  await mini.getByRole('link', { name: /^Now playing: / }).click()
  await expect(page).toHaveURL(/\/now-playing$/)
  await expect(mini).toBeHidden() // now playing has its own controls

  const seek = page.getByRole('slider', { name: 'Seek' })
  await expect(seek).toBeVisible()
  await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(0.5)
  const box = await seek.boundingBox()
  expect(box && box.width).toBeGreaterThan(240) // the full width between the two times
  expect(await axe(page)).toEqual([])

  await page.getByRole('button', { name: 'Queue' }).click()
  const queue = page.getByRole('dialog', { name: 'Up Next' })
  await expect(queue.getByRole('list', { name: 'Queue' }).getByRole('listitem')).toHaveCount(
    album.track_count,
  )
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(queue).toBeHidden()

  await page.getByRole('button', { name: 'Lyrics' }).click()
  await expect(page.getByRole('dialog', { name: 'Lyrics' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Pause', exact: true }).click()
  await page.screenshot({ path: 'test-results/screens/mobile-now-playing.png' })
})

// The phone layout (docs/DESIGN.md 3): no page scrolls sideways, the top bar
// holds the menu, a tap on a track plays it, and menus and dialogs open as bottom sheets.
test('phone pages fit the width; tap plays; menus and dialogs are bottom sheets', async ({
  signedIn: page,
}) => {
  test.setTimeout(60_000)
  const wide = () =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  for (const path of [
    '/albums',
    '/artists',
    '/labels',
    '/tracks',
    '/playlists',
    '/radio',
    '/folders',
    '/settings',
  ]) {
    await page.goto(path)
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await expect(page.getByRole('main')).not.toBeEmpty()
    expect(await wide(), `${path} scrolls sideways`).toBe(0)
  }
  // The top bar has the page's search and view menu beside the menu, once: not a kept page's too.
  await page.goto('/albums')
  await page.getByRole('list', { name: 'Albums' }).getByRole('link').first().click()
  await page.goBack()
  const bar = page.getByRole('banner').getByRole('button')
  await expect(bar).toHaveCount(3)
  for (const [i, name] of ['Search', 'View options', 'Menu'].entries())
    await expect(bar.nth(i)).toHaveAccessibleName(name)

  await page.goto('/tracks')
  const rows = page.getByRole('table', { name: 'Tracks' }).getByRole('row')
  await rows.nth(1).click()
  const mini = page.getByRole('region', { name: 'Player' })
  await expect(mini.getByRole('button', { name: 'Pause' })).toBeVisible()
  await mini.getByRole('button', { name: 'Pause' }).click()
  expect(await axe(page)).toEqual([])

  // Full width along the bottom edge, once it has slid up.
  const bottomSheet = (el: import('@playwright/test').Locator) =>
    expect
      .poll(async () => {
        const b = await el.boundingBox()
        return b && [Math.round(b.x), Math.round(b.width), Math.round(b.y + b.height)]
      })
      .toEqual([0, 390, 844])
  await page.goto('/albums')
  // A right-click opens the item's menu (touch and hold selects, below).
  await page.getByRole('list', { name: 'Albums' }).getByRole('link').first().click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // No axe while a menu is open: Radix's modal menu aria-hides the app around the toasts'
  // live region, which axe reports on every screen size.
  await bottomSheet(menu)
  // A parent opens its actions as a second sheet over the first.
  await menu.getByRole('menuitem', { name: 'Edit tags' }).click()
  await page.getByRole('menuitem', { name: /^Edit album/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit Album' })
  await expect(dialog).toBeVisible()
  await bottomSheet(dialog)
  expect(await wide()).toBe(0)
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')
})

// Touch as a phone sends it: Playwright's own tap has no hold and no drag.
type P = { x: number; y: number }
const middle = async (el: import('@playwright/test').Locator): Promise<P> => {
  // In the middle of the screen, clear of the bars at the top and bottom.
  await el.evaluate((e) => e.scrollIntoView({ block: 'center' }))
  const b = await el.boundingBox()
  if (!b) throw new Error('not on screen')
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

test('the paused player can be swiped away, which clears the queue', async ({ signedIn: page }) => {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: P) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  const mini = page.getByRole('region', { name: 'Player' })
  async function swipe(dx: number) {
    const b = await mini.boundingBox()
    if (!b) throw new Error('no player')
    const from = { x: b.x + 60, y: b.y + b.height / 2 }
    await touch('touchStart', from)
    for (let i = 1; i <= 6; i++) {
      await touch('touchMove', { x: from.x + (dx * i) / 6, y: from.y })
      await page.waitForTimeout(40)
    }
    await touch('touchEnd')
  }
  await page.goto('/tracks')
  await page.getByRole('table', { name: 'Tracks' }).getByRole('row').nth(1).click()
  await expect(mini.getByRole('button', { name: 'Pause' })).toBeVisible()
  await swipe(240) // playing: it stays
  await expect(mini.getByRole('button', { name: 'Pause' })).toBeVisible()
  await mini.getByRole('button', { name: 'Pause' }).click()
  const x = (await mini.boundingBox())?.x
  await swipe(60) // too short: it comes back
  await page.waitForTimeout(400)
  expect((await mini.boundingBox())?.x).toBe(x)
  await swipe(240)
  await expect(mini).toBeHidden()
  await expect(page).toHaveURL(/\/tracks/)
  // Nothing is left to play, also after a reload.
  await page.waitForTimeout(500)
  await page.reload()
  await expect(page.getByRole('table', { name: 'Tracks' })).toBeVisible()
  await expect(mini).toBeHidden()
})

test('menus drag up and down, close with ×, and a parent closes its own sheet', async ({
  signedIn: page,
}) => {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: P) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] })
  async function drag(from: P, dy: number) {
    await touch('touchStart', from)
    for (let i = 1; i <= 5; i++) await touch('touchMove', { x: from.x, y: from.y + (dy * i) / 5 })
    await touch('touchEnd')
  }
  const height = async (el: import('@playwright/test').Locator) => (await el.boundingBox())?.height ?? 0

  await page.goto('/albums')
  await page.getByRole('list', { name: 'Albums' }).getByRole('link').first().click()
  await page.getByRole('button', { name: 'More album actions' }).tap()
  const menu = page.locator('[role=menu]').first()
  const sub = page.locator('[role=menu]').nth(1)
  await expect(menu).toBeVisible()
  await page.waitForTimeout(500) // slid up

  // The labels in order: Download just above Delete.
  const labels = (await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim()).filter(Boolean)
  expect(labels.at(-1)).toMatch(/^Delete/)
  expect(labels.at(-2)).toMatch(/^Download/)

  // A parent opens its sheet over the darkened menu, and closes it again.
  const parent = menu.getByRole('menuitem', { name: 'Edit image' })
  await parent.tap()
  await expect(sub).toBeVisible()
  await expect.poll(() => menu.evaluate((e) => getComputedStyle(e).filter)).toBe('brightness(0.5)')
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'test-results/screens/mobile-submenu.png' })
  await parent.tap()
  await expect(sub).toBeHidden()
  await expect(menu).toBeVisible()
  // × on the second sheet closes that one only.
  await parent.tap()
  await expect(sub).toBeVisible()
  await page.waitForTimeout(500)
  await sub.getByRole('menuitem', { name: 'Close' }).tap()
  await expect(sub).toBeHidden()
  await expect(menu).toBeVisible()

  const own = await height(menu)
  const grip = menu.locator('[data-sheet-grip]')
  await drag(await middle(grip), -200)
  await expect.poll(() => height(menu)).toBe(844)
  await page.screenshot({ path: 'test-results/screens/mobile-menu-full.png' })
  await drag(await middle(grip), 200)
  await expect.poll(() => height(menu)).toBe(own)
  await drag(await middle(grip), 200)
  await expect(menu).toBeHidden()

  // Dialogs drag closed too, and popovers have the ×.
  await page.goto('/albums')
  await openView(page, 'Grid options')
  await page.getByRole('button', { name: 'Spacing', exact: true }).tap() // folded away at first
  await expect(page.getByRole('radiogroup', { name: 'Text spacing' })).toBeVisible()
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'test-results/screens/mobile-grid-options.png' })
  await page.getByRole('button', { name: 'Close', exact: true }).tap()
  await expect(page.getByRole('radiogroup', { name: 'Text spacing' })).toBeHidden()
})

test('touch and hold selects albums and tracks for one menu', async ({ signedIn: page }) => {
  const cdp = await page.context().newCDPSession(page)
  async function hold(at: P) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(850)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await page.goto('/albums')
  const links = page.getByRole('list', { name: 'Albums' }).getByRole('link')
  const bar = page.getByRole('toolbar', { name: 'Selection' })
  await hold(await middle(links.first()))
  await expect(bar).toContainText('1 album selected')
  await expect(page.locator('[role=menu]')).toHaveCount(0)
  // One album: its own menu, as before.
  await bar.getByRole('button', { name: 'Actions for the selection' }).tap()
  await page.getByRole('menuitem', { name: 'Edit tags' }).tap()
  await expect(page.getByRole('menuitem', { name: 'Edit album…' })).toBeVisible()
  await page.keyboard.press('Escape')

  await links.nth(1).tap()
  await expect(bar).toContainText('2 albums selected')
  await expect(page).toHaveURL(/\/albums$/)
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/mobile-selection.png' })
  await bar.getByRole('button', { name: 'Actions for the selection' }).tap()
  await page.getByRole('menuitem', { name: 'Edit tags' }).tap()
  await expect(page.getByRole('menuitem', { name: 'Batch edit…' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Edit album…' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Batch edit…' }).tap()
  await expect(page.getByRole('dialog')).toContainText('2 selected albums')
  await page.keyboard.press('Escape')
  await links.nth(1).tap()
  await links.first().tap()
  await expect(bar).toBeHidden()
  await links.first().tap() // nothing selected: a tap opens again
  await expect(page).toHaveURL(/\/albums\/\d+$/)

  // Tracks on the album page and in the Tracks tab.
  const rows = page.getByRole('table', { name: 'Tracks' }).getByRole('row')
  await expect(rows.nth(1)).toBeVisible()
  await page.waitForTimeout(500) // its picture has grown into place
  await page.screenshot({ path: 'test-results/screens/mobile-album.png', fullPage: true })
  await hold(await middle(rows.nth(1)))
  await expect(bar).toContainText('1 track selected')
  await expect(page.getByRole('region', { name: 'Player' })).toBeHidden() // it did not play
  await bar.getByRole('button', { name: 'Clear selection' }).tap()
  await page.goto('/tracks')
  await hold(await middle(rows.nth(2)))
  await rows.nth(4).tap()
  await expect(bar).toContainText('2 tracks selected')
  await bar.getByRole('button', { name: 'Actions for the selection' }).tap()
  await expect(page.getByRole('menuitem', { name: 'Add to playlist…' })).toBeVisible()
  await page.keyboard.press('Escape')

  // The test library has no labels.
  await page.route('**/api/labels', (r) =>
    r.fulfill({ json: [{ name: 'Tone Records', album_count: 1, track_count: 3, has_image: false }] }),
  )
  for (const [path, count] of [
    ['/artists', '1 artist selected'],
    ['/labels', '1 label selected'],
  ]) {
    await page.goto(path)
    await hold(await middle(page.getByRole('main').getByRole('listitem').first()))
    await expect(bar).toContainText(count)
  }
})

test('the now playing bar takes the accent, readable in both modes', async ({
  signedIn: page,
  setMode,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Appearance' }).click()
  const saved = page.waitForResponse((r) => r.url().endsWith('/ui.player_accent') && r.ok())
  await page
    .getByRole('radiogroup', { name: 'Now playing bar' })
    .getByRole('radio', { name: 'Accent' })
    .click()
  await saved
  try {
    for (const mode of ['light', 'dark'] as const) {
      await setMode(mode)
      await page.goto('/tracks')
      await page.getByRole('table', { name: 'Tracks' }).getByRole('row').nth(1).click()
      const mini = page.getByRole('region', { name: 'Player' })
      await mini.getByRole('button', { name: 'Pause' }).click()
      await expect(mini).toHaveClass(/player-accent/)
      expect(await axe(page)).toEqual([])
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.getByRole('contentinfo', { name: 'Player' })).toHaveClass(/player-accent/)
      await page.waitForTimeout(400) // the tabs' highlight has slid into place
      expect(await axe(page)).toEqual([])
      await page.setViewportSize({ width: 390, height: 844 })
    }
  } finally {
    await request.put('/api/me/settings/ui.player_accent', { headers: auth, data: { value: false } })
  }
})

test('review and approve an assistant proposal from the phone', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/settings#assistant')
  await page.getByLabel('OpenRouter API key').fill(TEST_KEY)
  await page
    .getByRole('dialog', { name: 'Apps and Services' })
    .getByRole('region', { name: 'Assistant' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await expect(page.getByText(`ending in ${TEST_KEY.slice(-4)}`)).toBeVisible()
  await chooseModel(page, 'Mock model')

  await page.goto('/albums')
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('button', { name: 'Assistant' }).click()
  const sheet = page.getByRole('dialog', { name: 'Assistant' })
  await sheet.getByLabel('Message the assistant').fill('Standardise these genres')
  await sheet.getByLabel('Message the assistant').press('Enter')
  const card = sheet.getByRole('article', { name: /^Proposal: Genre/ })
  await expect(card).toBeVisible()
  expect(await axe(page)).toEqual([])

  await card.getByRole('button', { name: 'Review' }).click()
  const review = page.getByRole('dialog').filter({ hasNot: page.getByLabel('Message the assistant') })
  await expect(review).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(review).toBeHidden()
  await expect(sheet).toBeVisible()

  const lib = await (await request.get('/api/library/settings', { headers: auth })).json()
  await request.put('/api/library/settings', { headers: auth, data: { ...lib, read_only: false } })
  try {
    await card.getByRole('button', { name: 'Approve' }).click()
    await expect(page.getByText(/changes? applied/i).first()).toBeVisible({ timeout: 20_000 })
    await expect(card).toBeHidden()
    await page.screenshot({ path: 'test-results/screens/mobile-assistant.png' })

    // Put the library back for the other tests: undo the plan the approval ran.
    const [plan] = await (await request.get('/api/plans?status=applied&limit=1', { headers: auth })).json()
    const undo = await request.post(`/api/plans/${plan.id}/undo`, { headers: auth })
    expect(undo.status()).toBe(202)
    const job = (await undo.json()).id
    await expect
      .poll(async () => (await (await request.get(`/api/jobs/${job}`, { headers: auth })).json()).status, {
        timeout: 20_000,
      })
      .toBe('done')
  } finally {
    await request.put('/api/library/settings', { headers: auth, data: { ...lib, read_only: lib.read_only } })
    // assistant.spec sets the assistant up from scratch: remove the key and this conversation.
    const convs = await (await request.get('/api/assistant/conversations', { headers: auth })).json()
    for (const c of convs as { id: number }[])
      await request.delete(`/api/assistant/conversations/${c.id}`, { headers: auth })
    await request.delete('/api/assistant/key', { headers: auth })
  }
})

test('settings list signed-in devices and sign one out', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const made = await request.post('/api/auth/device-tokens', { headers: auth, data: { name: 'E2E phone' } })
  expect(made.ok()).toBeTruthy()
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Apps and Services' }).click()
  const devices = page.getByRole('list', { name: 'Signed-in devices' })
  await expect(devices).toContainText('E2E phone')
  await expect(page.getByText(/No Android app on this server|Get Krill for Android/)).toBeVisible()
  expect(await axe(page)).toEqual([])
  page.once('dialog', (d) => void d.accept())
  await devices.getByRole('button', { name: 'Sign out E2E phone' }).click()
  await expect(devices).not.toContainText('E2E phone')
  // Phones find sign-out in the menu at the right of the top bar.
  await page.keyboard.press('Escape')
  await page.getByRole('banner').getByRole('button', { name: 'Menu' }).click()
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
})

test('the play button and its shadow stay clear of the player bar’s edge, and can be told from a black bar', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const put = (key: string, value: unknown) =>
    request.put(`/api/me/settings/${key}`, { headers: auth, data: { value } })
  const accents = { dark: '#0266FC', light: '#FF2E88' }
  await put('ui.theme', { mode: 'light', accents, look: 'lively', mainColor: true })
  await put('ui.player_accent', true)
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/tracks')
    await page.getByRole('table', { name: 'Tracks' }).getByRole('row').nth(1).click()
    const bar = page.getByRole('region', { name: 'Player' })
    const play = bar.getByRole('button', { name: /^(Play|Pause)$/ })
    await expect(play).toBeVisible()
    await page.screenshot({ path: 'test-results/screens/phone-bars-black.png' })
    const shadow = await play.evaluate((el) => getComputedStyle(el).boxShadow)
    expect(shadow).toContain('oklab(') // the tabs' colour, darkened
    const down = Number(/\) \d+px (\d+)px/.exec(shadow)?.[1])
    const bottom = (el: Element) => el.getBoundingClientRect().bottom
    const edge = await bar.evaluate((el) => parseFloat(getComputedStyle(el).borderBottomWidth))
    const room = (await bar.evaluate(bottom)) - edge - (await play.evaluate(bottom)) - down
    expect(room).toBeGreaterThanOrEqual(4)
    // The current tab is a circle, centred on its icon once it has landed.
    const nav = page.getByRole('navigation', { name: 'Main' })
    await nav.getByRole('link', { name: 'Radio' }).click()
    await expect(nav.getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page')
    const circle = nav.locator('ul > span')
    await circle.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const box = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return [x, y, width, height].map(Math.round)
    }
    const at = await circle.evaluate(box)
    expect(at[2]).toBe(at[3])
    expect(at).toEqual(await nav.locator('[aria-current] [data-tab-mark]').evaluate(box))
    // Another accent keeps the black shadow.
    await put('ui.theme', {
      mode: 'light',
      accents,
      look: 'lively',
      livelyAccents: { dark: '#FF7A00', light: '#FF7A00' },
    })
    await page.reload()
    await expect.poll(() => play.evaluate((el) => getComputedStyle(el).boxShadow)).not.toContain('oklab(')
    await page.screenshot({ path: 'test-results/screens/phone-bars-orange.png' })
  } finally {
    await put('ui.player_accent', false)
    await put('ui.theme', { mode: 'dark', accents })
  }
})

test('now playing shrinks into the player bar in the bar’s own colour', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const put = (key: string, value: unknown) =>
    request.put(`/api/me/settings/${key}`, { headers: auth, data: { value } })
  const accents = { dark: '#0266FC', light: '#FF2E88' }
  await put('ui.theme', { mode: 'dark', accents, look: 'lively' })
  await put('ui.player_accent', true)
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/tracks')
    await page.getByRole('table', { name: 'Tracks' }).getByRole('row').nth(1).click()
    const bar = page.getByRole('region', { name: 'Player' })
    await expect(bar).toHaveClass(/player-accent/)
    const fill = (el: Element) => getComputedStyle(el).backgroundColor
    const colour = await bar.evaluate(fill)
    const button = await bar.getByRole('button', { name: 'Pause' }).evaluate(fill)
    await bar.getByRole('link', { name: /Now playing/ }).click()
    const close = page.getByRole('button', { name: 'Close now playing' })
    await expect(close).toBeVisible()
    await page.waitForTimeout(500) // grown
    // The bar it turns into has the real one's colours, not the view's.
    const copy = page.locator('[data-np-mini] button[aria-label="Pause"]')
    expect(await copy.evaluate(fill)).toBe(button)
    // What fills the panel on every frame of the way down, by how tall it still is.
    const frames = await close.evaluate(async (button) => {
      const sheet = button.closest('main') as HTMLElement
      const seen: { height: number; fill: string }[] = []
      button.click()
      while (sheet.isConnected) {
        await new Promise(requestAnimationFrame)
        if (sheet.isConnected)
          seen.push({ height: sheet.offsetHeight, fill: getComputedStyle(sheet).backgroundColor })
      }
      return seen
    })
    expect(frames[0].fill).not.toBe(colour)
    const small = frames.filter((f) => f.height < 300)
    expect(small.length).toBeGreaterThan(0)
    expect(new Set(small.map((f) => f.fill))).toEqual(new Set([colour]))
  } finally {
    await put('ui.player_accent', false)
    await put('ui.theme', { mode: 'dark', accents })
  }
})
