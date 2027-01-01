import { axe, expect, openSection, openView, test, USERNAME } from './fixtures'

// The December batch: split artist from title, genre list rebuild, issue icons, background grid,
// the text cursor, and on phones the Tracks table, swipe down on now playing and the tab bar.

test('grey text stays readable on highlighted track rows', async ({ signedIn: page, setMode }) => {
  for (const mode of ['dark', 'light'] as const) {
    await setMode(mode)
    await page.goto('/tracks')
    const rows = page.getByTestId('tracks-scroll').getByRole('row')
    await rows.nth(1).click()
    await expect(rows.nth(1)).toHaveClass(/ bg-accent/)
    await rows.nth(3).hover()
    expect(await axe(page)).toEqual([])
    await rows.nth(2).click({ modifiers: ['ControlOrMeta'] })
    await expect(rows.nth(2)).toHaveAttribute('aria-selected', 'true')
    // The accent that tints it into the least contrast.
    await page.evaluate(
      ([accent, text]) => {
        document.documentElement.style.setProperty('--krill-accent', accent)
        document.documentElement.style.setProperty('--krill-accent-fg', text)
      },
      mode === 'dark' ? ['#F5F5F0', '#111111'] : ['#111111', '#FFFFFF'],
    )
    await rows.nth(2).hover()
    expect(await axe(page)).toEqual([])
  }
})

test('split artist from title: separator, which comes first, and a preview', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  const rows = page.getByTestId('tracks-scroll').getByRole('row')
  await rows.nth(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit tags' }).click()
  await page.getByRole('menuitem', { name: 'Split artist from title…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Separator for operation 1')).toHaveValue(' - ')
  await dialog.getByLabel('Example title for operation 1').fill('cr - stained blue')
  await expect(dialog.getByRole('status').filter({ hasText: 'Artist' })).toHaveText(
    'Artist “cr”, title “stained blue”',
  )
  await dialog.getByRole('radio', { name: 'Title first' }).click()
  await expect(dialog.getByRole('status').filter({ hasText: 'Artist' })).toHaveText(
    'Artist “stained blue”, title “cr”',
  )
  expect(await axe(page)).toEqual([])
})

test('settings: genre rebuild asks first, issue rules and the background grid', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/settings#genres-moods-and-styles')
  // Rebuild previews first; saying no changes nothing.
  const asked: string[] = []
  page.on('dialog', (d) => {
    asked.push(d.message())
    void d.dismiss()
  })
  const before = await (await request.get('/api/vocab?kind=genre', { headers: auth })).json()
  await page.getByRole('button', { name: 'Rebuild from library…' }).click()
  await expect.poll(() => asked.length || page.getByText('already matches').count()).toBeGreaterThan(0)
  expect(await (await request.get('/api/vocab?kind=genre', { headers: auth })).json()).toEqual(before)

  // The issue rules wait behind their heading; the lists the link leads to are open.
  const rules = page.getByRole('list', { name: 'Issue rules' })
  await expect(rules).toBeHidden()
  await page.getByRole('heading', { name: 'Issue Flags' }).click()
  await expect(rules.getByRole('checkbox', { name: 'No cover art' })).toBeChecked()
  const numbers = rules.getByRole('checkbox', { name: 'A track without a track number' })
  await expect(numbers).not.toBeChecked()
  // A ticked rule is saved on the server, so it lasts past a reload.
  await numbers.click()
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/me/settings', { headers: auth })).json())['ui.flag_rules']?.rules,
    )
    .toContain('missing_track_number')
  await numbers.click()
  await expect(numbers).not.toBeChecked()
  // A tag added to the list every track should have saves at once, and so does a rule of your own.
  const settings = async () => (await request.get('/api/me/settings', { headers: auth })).json()
  await rules.getByRole('checkbox', { name: 'A track without one of these tags' }).click()
  const tags = page.getByLabel('Another tag').first()
  await tags.fill('composer')
  await tags.press('Enter')
  await expect
    .poll(async () => JSON.stringify((await settings())['ui.flag_rules'] ?? {}))
    .toContain('composer')
  await page.getByRole('button', { name: 'Add rule' }).click()
  const mine = page.getByRole('dialog', { name: /rule/i })
  await expect(mine).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/issue-rule.png' })
  await mine.getByRole('button', { name: 'Cancel' }).click()
  await request.delete('/api/me/settings/ui.flag_rules', { headers: auth })

  // The text cursor: the browser's own, plain black or white, never the accent.
  const caret = await page
    .getByRole('textbox', { name: 'New genre' })
    .evaluate((el) => getComputedStyle(el).caretColor)
  expect(['rgb(0, 0, 0)', 'rgb(255, 255, 255)']).toContain(caret)

  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await openSection(page, 'Theme')
  const grid = page.getByRole('switch', { name: 'Show background pattern' })
  await grid.click() // the setting lands a tick later, so not .check()
  await expect(grid).toBeChecked()
  await expect(page.locator('html')).toHaveClass(/grid-on/)
  // Behind the main panel's items only: not its header row, nor around the panel.
  const drawn = (sel: string) =>
    page.locator(sel).evaluate((el) => getComputedStyle(el).backgroundImage.includes('gradient'))
  expect([
    await drawn('main'),
    await drawn('.grid-page'),
    await drawn('aside[aria-label="Details"]'),
  ]).toEqual([true, false, false])
  expect(
    await page.locator('main [data-browse-header]').evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe('rgba(0, 0, 0, 0)')
  await page.screenshot({ path: 'test-results/screens/grid-desktop.png' })
  await page.getByRole('button', { name: 'Adjust pattern' }).click()
  await page.getByRole('slider', { name: /Square size/ }).fill('40')
  await expect
    .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--grid-size')))
    .toBe('40px')
  const patterns = page.getByRole('radiogroup', { name: 'Pattern' })
  await expect(patterns.getByRole('radio')).toHaveCount(5)
  for (const name of ['Dots', 'Lines', 'Diagonals', 'Diamonds', 'Squares']) {
    await patterns.getByRole('radio', { name }).click()
    await expect(page.locator('html')).toHaveAttribute('data-grid', name.toLowerCase())
    expect(await drawn('main')).toBe(true)
  }
  await page.getByRole('button', { name: 'Reset' }).click()
  // The page stays until this is saved, or the next test can start with the grid on.
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PUT' &&
      r.url().includes('/api/me/settings/') &&
      (r.request().postData() ?? '').includes('"on":false'),
  )
  await grid.click()
  await expect(grid).not.toBeChecked()
  await expect(page.locator('html')).not.toHaveClass(/grid-on/)
  await saved
})

test('grid options: the issue icon on albums with problems', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const albums = await (await request.get('/api/albums?limit=5', { headers: auth })).json()
  const first = albums.items[0]
  await page.route('**/api/library/album-flags**', (r) =>
    r.fulfill({ json: [{ id: first.id, flags: ['mixed_years', 'missing_art'], missing: [] }] }),
  )
  await page.goto('/albums')
  await openView(page, 'Grid options')
  await page.getByRole('checkbox', { name: 'Issue icon' }).check()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Issues: Tracks from different years; No cover art')).toHaveCount(1)
  await openView(page, 'Grid options')
  // Spacing and the fields fold away; open, the spacing has an extra small.
  await page.getByRole('button', { name: 'Spacing', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'XS' })).toBeVisible()
  await page.getByRole('checkbox', { name: 'Issue icon' }).uncheck()
  const pills = page.getByRole('radiogroup', { name: 'Pill size' }).getByRole('radio')
  await expect(pills).toHaveText(['S', 'M', 'L'])
  expect((await pills.first().boundingBox())?.width).toBeGreaterThan(55)
  await page.screenshot({ path: 'test-results/screens/grid-options.png' })
  await page.keyboard.press('Escape')

  // The filter: only albums with an issue flag, and only tracks on them.
  const only = page.getByRole('checkbox', { name: 'Issue flags only' })
  for (const [path, what] of [
    ['/albums', 'albums'],
    ['/tracks', 'tracks'],
  ]) {
    await page.goto(path)
    await openView(page, 'Filter')
    await only.click()
    await page.keyboard.press('Escape')
    if (what === 'albums') {
      await expect(page.getByRole('list', { name: 'Albums' }).getByRole('listitem')).toHaveCount(1)
    } else {
      await expect(page.getByTestId('tracks-scroll').getByRole('table')).toHaveAttribute(
        'aria-rowcount',
        String(first.track_count + 1),
      )
    }
    await openView(page, 'Filter')
    await page.getByRole('button', { name: 'Clear filter' }).click()
    await page.keyboard.press('Escape')
  }
})

test('a wrong "offline" from the device does not stop pages loading', async ({ signedIn: page }) => {
  await page.goto('/albums')
  await expect(page.getByRole('list', { name: 'Albums' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('navigation', { name: 'Library views' }).getByRole('link', { name: 'Artists' }).click()
  await expect(page.getByRole('list', { name: 'Artists' })).toBeVisible()
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('tracks: a list, or a table with its own columns', async ({ signedIn: page }) => {
    await page.goto('/tracks')
    const scroll = page.getByTestId('tracks-scroll')
    const rows = scroll.getByRole('row')
    await expect(rows.first()).toBeVisible()
    await expect(scroll.getByRole('columnheader')).toHaveCount(0)
    // The count sits beside krill in the top row, as a number alone.
    await expect(page.getByRole('link', { name: 'Krill, go to the library' }).locator('xpath=..')).toHaveText(
      /\d+/,
    )
    await page.screenshot({ path: 'test-results/screens/mobile-tracks-list.png' })
    const sideways = () => scroll.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(await sideways()).toBe(0)
    expect(await axe(page)).toEqual([])

    await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'Table' }).click()
    await expect(scroll.getByRole('columnheader', { name: /Title/ })).toBeVisible()
    await openView(page, 'Columns')
    for (const name of ['Album', 'Year', 'Format', 'Genre'])
      await page.getByRole('button', { name: `Show ${name}`, exact: true }).click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/screens/mobile-columns.png' })
    await page.keyboard.press('Escape')
    await expect(scroll.getByRole('columnheader', { name: /Genre/ })).toHaveCount(1)
    expect(await sideways()).toBeGreaterThan(100)
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/screens/mobile-tracks-table.png' })

    // The artwork is a column of its own: off until asked for, always the first, with no arrows.
    await expect(scroll.getByRole('columnheader', { name: 'Artwork' })).toHaveCount(0)
    await openView(page, 'Columns')
    await page.getByRole('button', { name: 'Show Artwork' }).click()
    await expect(page.getByRole('button', { name: /Move Artwork/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Move Title right' }).click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/screens/mobile-columns-art.png' })
    await page.keyboard.press('Escape')
    await expect(scroll.getByRole('columnheader').first()).toHaveText('Artwork')
    await expect(rows.nth(2).getByRole('cell').first().locator('img')).toBeVisible()
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/screens/mobile-tracks-art.png' })

    // A pressed row stays where it is: its flash never moves it.
    const row = rows.nth(4)
    const top = async () => Math.round((await row.boundingBox())?.y ?? 0)
    const before = await top()
    await row.dispatchEvent('click', { ctrlKey: true })
    for (let i = 0; i < 6; i++) expect(Math.abs((await top()) - before)).toBeLessThan(3)
    await page.getByRole('button', { name: 'Clear selection' }).click()
    expect(await axe(page)).toEqual([])

    await openView(page, 'Columns')
    await page.getByRole('button', { name: 'Reset' }).click()
    await page.keyboard.press('Escape')
    await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name: 'List' }).click()
  })

  test('the background grid stays put, and colours are picked in a sheet', async ({ signedIn: page }) => {
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    await openSection(page, 'Theme')
    const grid = page.getByRole('switch', { name: 'Show background pattern' })
    await grid.click()
    await expect(grid).toBeChecked()
    await page.getByRole('button', { name: 'Dark mode accent: colour picker' }).click()
    const picker = page.getByRole('dialog', { name: 'Dark mode accent: colour picker' })
    await picker.getByRole('slider', { name: 'Hue' }).fill('120')
    await expect(picker.getByLabel('Hex')).not.toHaveValue('#0266FC')
    expect(await axe(page)).toEqual([])
    await page.waitForTimeout(400)
    await page.screenshot({ path: 'test-results/screens/mobile-colour.png' })
    await picker.getByRole('radio', { name: 'Electric Blue' }).click()
    await expect(picker.getByLabel('Hex')).toHaveValue('#0266FC')
    await page.goto('/albums')
    const layer = () =>
      page.evaluate(() => {
        const s = getComputedStyle(document.querySelector('.grid-page') as Element, '::before')
        return [s.position, s.backgroundImage.includes('gradient')]
      })
    await expect.poll(layer).toEqual(['fixed', true])
    await page.screenshot({ path: 'test-results/screens/mobile-grid.png' })
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    await openSection(page, 'Theme')
    await grid.click()
    await expect(grid).not.toBeChecked()
  })

  test('the scroll bar is enough in a browser: no drag handle', async ({ signedIn: page }) => {
    await page.goto('/albums')
    await expect(page.getByRole('list', { name: 'Albums' })).toBeVisible()
    await expect(page.getByTestId('fast-scroll')).toHaveCount(0)
  })

  test('the menu is two rows of three, then the user and Settings', async ({ signedIn: page }) => {
    await page.goto('/albums')
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.waitForTimeout(400) // slid up
    const menu = page.getByRole('dialog')
    const at = async (role: 'link' | 'button', name: string | RegExp) => {
      const box = await menu.getByRole(role, { name }).boundingBox()
      return { x: box?.x ?? 0, y: box?.y ?? 0 }
    }
    const rows = [
      [await at('button', 'Assistant'), await at('link', 'Health'), await at('link', 'Tidy Values')],
      [await at('link', 'Downloads'), await at('button', 'Rescan'), await at('button', /Trash/)],
      [await at('button', 'Sign out'), await at('link', 'Settings')],
    ]
    for (const row of rows.slice(0, 2)) {
      expect(new Set(row.map((b) => b.y)).size).toBe(1)
      expect(row[0].x < row[1].x && row[1].x < row[2].x).toBe(true)
    }
    expect(rows[0][0].y < rows[1][0].y && rows[1][0].y < rows[2][1].y).toBe(true)
    // The profile and signing out are one button in two parts, 2:1.
    const mine = await menu.getByRole('link', { name: 'owner, your profile' }).boundingBox()
    const out = await menu.getByRole('button', { name: 'Sign out' }).boundingBox()
    expect((mine?.width ?? 0) / (out?.width ?? 1)).toBeCloseTo(2, 0)
    expect(Math.abs((mine?.x ?? 0) + (mine?.width ?? 0) - (out?.x ?? 0))).toBeLessThan(4)
    await page.screenshot({ path: 'test-results/screens/mobile-menu.png' })
    expect(await axe(page)).toEqual([])
    await menu.getByRole('link', { name: 'owner, your profile' }).click()
    await expect(page.getByRole('dialog', { name: 'Profiles and Sign-In' })).toBeVisible()
  })

  test('Jobs and History have no description in the top row', async ({ signedIn: page }) => {
    for (const [path, text] of [
      ['/jobs', /^Background work/],
      ['/history', /^Changes waiting for your review/],
    ] as const) {
      await page.goto(path)
      await expect(page.getByText(text)).toBeAttached()
      await expect(page.getByText(text)).toBeHidden()
      await page.screenshot({ path: `test-results/screens/phone${path.replace('/', '-')}.png` })
    }
  })

  test('now playing grows out of the mini player and shrinks back into it', async ({
    signedIn: page,
    request,
    token,
  }) => {
    const auth = { Authorization: `Bearer ${token}` }
    const albums = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
    const album = albums.items.find((a: { track_count: number }) => a.track_count >= 3)
    await page.goto(`/albums/${album.id}`)
    await page
      .getByRole('main')
      .getByRole('button', { name: /^Play “/ })
      .click()
    const mini = page.getByRole('region', { name: 'Player' })
    await expect(mini.getByRole('button', { name: 'Pause' })).toBeVisible()
    await page.waitForTimeout(800) // the dot is off the corner
    await page.screenshot({ path: 'test-results/screens/mobile-mini-player.png' })
    const nav = page.getByRole('navigation', { name: 'Main' })
    const box = async (l: import('@playwright/test').Locator) => {
      const b = await l.boundingBox()
      if (!b) throw new Error('not on screen')
      return b
    }
    const tab = await box(nav.getByRole('link').first())
    await page.evaluate(() => window.scrollTo(0, 90))
    const home = await box(mini)
    expect(Math.abs(home.height - tab.height)).toBeLessThan(3)

    // Every frame from here: the panel's top edge, and its foot against the tabs' top edge.
    await page.evaluate(() => {
      const frames: { top: number; gap: number; p: string }[] = []
      Object.assign(window, { frames })
      const next = () => {
        const card = document.querySelector('[data-np-mini]')?.parentElement
        const tabs = document.querySelector('[data-bottom-bar] nav')
        if (card && tabs) {
          const b = card.getBoundingClientRect()
          const { top } = tabs.getBoundingClientRect()
          frames.push({ top: b.top, gap: card.style.top ? top - b.bottom : 0, p: location.pathname })
        }
        requestAnimationFrame(next)
      }
      next()
    })
    type Frames = { top: number; gap: number }[]
    const frames = () => page.evaluate(() => (window as unknown as { frames: Frames }).frames.splice(0))
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 150, y }] })
    const drag = async (from: number, to: number) => {
      await touch('touchStart', from)
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', from + ((to - from) * i) / 10)
        await page.waitForTimeout(16)
      }
    }
    const card = page.getByRole('main').filter({ has: page.getByRole('region', { name: 'Track' }) })

    await mini.getByRole('link', { name: /^Now playing: / }).click()
    await expect(page).toHaveURL(/\/now-playing$/)
    await expect.poll(async () => (await box(card)).height).toBeGreaterThan(800) // the whole screen
    const opened = await frames()
    expect(opened[0].top).toBeGreaterThan(home.y - 40) // out of the mini player's place
    expect(opened.every((f, i) => i === 0 || f.top <= opened[i - 1].top + 1)).toBe(true)
    await expect(mini).toBeHidden()
    await page.screenshot({ path: 'test-results/screens/mobile-now-playing.png' })
    expect(await axe(page)).toEqual([])

    // Down with the finger: the page it was opened from shows above it, where it was.
    await drag(250, 600)
    await page.screenshot({ path: 'test-results/screens/mobile-pull-down.png' })
    expect(await page.evaluate(() => window.scrollY)).toBe(90)
    // The rest of the way it never comes back up, never leaves the tabs' edge, and ends exactly
    // where the mini player is.
    await touch('touchEnd')
    await expect(page).toHaveURL(new RegExp(`/albums/${album.id}$`))
    await expect(mini).toBeVisible()
    const closed = await frames()
    expect(closed.filter((f, i) => i > 0 && f.top < closed[i - 1].top - 1)).toEqual([])
    expect(closed.every((f) => Math.abs(f.gap) < 1)).toBe(true)
    expect(Math.abs((closed.at(-1)?.top ?? 0) + 2 - home.y)).toBeLessThan(1)
    expect(await box(mini)).toEqual(home)

    // A short pull springs back; the arrow and Back close it too.
    await mini.getByRole('link', { name: /^Now playing: / }).click()
    await expect.poll(async () => (await box(card)).height).toBeGreaterThan(800)
    await drag(250, 340)
    await page.waitForTimeout(100) // stopped: no flick
    await touch('touchEnd')
    await page.waitForTimeout(500)
    await expect(page).toHaveURL(/\/now-playing$/)
    await page.getByRole('button', { name: 'Close now playing' }).click()
    await expect(page).toHaveURL(new RegExp(`/albums/${album.id}$`))
    await expect(mini).toBeVisible()

    // Up from the mini player with the finger.
    await drag(home.y + 25, 300)
    await expect(page).toHaveURL(/\/now-playing$/)
    await page.waitForTimeout(100)
    expect((await box(card)).y).toBeLessThan(320)
    expect((await box(card)).y).toBeGreaterThan(280) // under the finger
    await touch('touchEnd')
    await expect.poll(async () => (await box(card)).height).toBeGreaterThan(800)
    await page.goBack()
    await expect(mini).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/albums/${album.id}$`))
    await mini.getByRole('button', { name: 'Pause' }).click()
  })

  test('an album opens by its picture growing into the page, and goes back into the grid', async ({
    signedIn: page,
  }) => {
    await page.goto('/albums')
    const link = page.getByRole('list', { name: 'Albums' }).getByRole('link').first()
    await expect(link.locator('img')).toBeVisible()
    // Its data is here already: a page that takes longer than 300 ms opens without the motion.
    await link.click()
    await expect(page.locator('[data-hero]')).toBeVisible()
    await page.goBack()
    await expect(link).toBeVisible()
    await page.waitForTimeout(500)
    // The moving picture (::view-transition-group(item)): where it starts and ends.
    await page.evaluate(() => {
      const seen: { from: string; to: string }[] = []
      Object.assign(window, { seen })
      const next = () => {
        for (const a of document.getAnimations()) {
          const e = a.effect as KeyframeEffect
          if (e.pseudoElement !== '::view-transition-group(item)' || a.id === 'seen') continue
          a.id = 'seen'
          const [from, to] = e.getKeyframes()
          seen.push({ from: String(from.width), to: String(to?.width ?? '') })
        }
        requestAnimationFrame(next)
      }
      next()
    })
    const seen = () => page.evaluate(() => (window as unknown as { seen: { from: string }[] }).seen)
    const small = await link.locator('[data-tile]').evaluate((el) => el.getBoundingClientRect().width)
    await link.click()
    await expect(page).toHaveURL(/\/albums\/\d+$/)
    await expect(page.locator('[data-hero]')).toBeVisible()
    await expect.poll(async () => (await seen()).length).toBe(1)
    expect(parseFloat((await seen())[0].from)).toBeCloseTo(small, 0)
    const big = await page.locator('[data-hero]').evaluate((el) => el.getBoundingClientRect().width)
    expect(big).toBeGreaterThan(small)
    await page.goBack()
    await expect(page).toHaveURL(/\/albums$/)
    await expect.poll(async () => (await seen()).length).toBe(2)
    expect(parseFloat((await seen())[1].from)).toBeCloseTo(big, 0)
    await expect(link).toBeVisible()
    await expect(page.locator('[style*="view-transition-name: item"]')).toHaveCount(0)

    // A tap while it grows is not lost: it ends the motion and reaches what is under it.
    await page.waitForTimeout(500)
    await link.click()
    await expect.poll(async () => (await seen()).length).toBe(3)
    const more = await page
      .getByRole('button', { name: 'More album actions' })
      .evaluate((el) => el.getBoundingClientRect().toJSON() as { x: number; y: number })
    await page.touchscreen.tap(more.x + 16, more.y + 16)
    await expect(page.getByRole('menu')).toBeVisible()
  })
})

for (const [name, viewport] of [
  ['phone', { width: 390, height: 600 }],
  ['desktop', { width: 1280, height: 760 }],
] as const)
  test(`${name}: back from an item opened further down finds the grid as it was`, async ({
    signedIn: page,
  }) => {
    await page.setViewportSize(viewport)
    const place = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-page]:not([hidden]) > .overflow-y-auto')
        return Math.round(Math.max(window.scrollY, box?.scrollTop ?? 0))
      })
    await page.route('**/api/labels', (r) =>
      r.fulfill({
        json: Array.from({ length: 30 }, (_, i) => ({
          name: `Label ${i + 10}`,
          album_count: 1,
          track_count: 1,
          has_image: false,
        })),
      }),
    )
    // How many pictures have moved between a grid and a page. Three columns, so the grids scroll.
    await page.addInitScript(() => {
      const grid = { size: 160, gap: 16, deskCols: 3, order: [], fields: {} }
      for (const kind of ['album', 'artist'])
        localStorage.setItem(`krill.${kind}Grid.${kind === 'album' ? 'v2' : 'v1'}`, JSON.stringify(grid))
      const w = Object.assign(window, { moved: 0, from: 0 })
      const next = () => {
        for (const a of document.getAnimations()) {
          if ((a.effect as KeyframeEffect).pseudoElement !== '::view-transition-group(item)') continue
          if (a.id === 'seen') continue
          a.id = 'seen'
          w.moved++
          w.from = new DOMMatrix(String((a.effect as KeyframeEffect).getKeyframes()[0].transform)).f
        }
        requestAnimationFrame(next)
      }
      next()
    })
    const moved = () => page.evaluate(() => (window as unknown as { moved: number }).moved)
    for (const list of ['Albums', 'Artists', 'Labels']) {
      await page.goto(`/${list.toLowerCase()}`)
      const last = page.getByRole('list', { name: list }).getByRole('link').last()
      await last.scrollIntoViewIfNeeded()
      await page.waitForTimeout(300)
      const at = await place()
      if (list !== 'Artists') expect(at).toBeGreaterThan(50)
      await last.click()
      await expect(page.locator('[data-page]:not([hidden]) [data-hero]')).toBeVisible()
      await expect.poll(place).toBe(0) // the item's page starts at its top
      await page.waitForTimeout(500)
      const before = await moved()
      const hero = await page
        .locator('[data-page]:not([hidden]) [data-hero]')
        .evaluate((el) => el.getBoundingClientRect().top)
      await page.goBack()
      await expect(last).toBeInViewport()
      await expect.poll(moved).toBe(before + 1) // into its tile
      // From where it was on the page: the browser must not scroll that page first.
      const from = await page.evaluate(() => (window as unknown as { from: number }).from)
      expect(Math.abs(from - hero)).toBeLessThan(2)
      expect(await place()).toBe(at)
      await page.waitForTimeout(500)
      await last.click() // and it opens again
      await expect(page).toHaveURL(new RegExp(`/${list.toLowerCase()}/.+`))
    }

    // One in another: an album from an artist's page, then back twice.
    await page.goto('/artists')
    const artist = page.getByRole('list', { name: 'Artists' }).getByRole('link').first()
    await artist.click()
    const album = page.getByRole('list', { name: 'Albums' }).getByRole('link').last()
    await album.scrollIntoViewIfNeeded()
    await page.waitForTimeout(500)
    await album.click()
    await expect(page).toHaveURL(/\/albums\/\d+$/)
    await page.waitForTimeout(500)
    await page.goBack()
    await expect(album).toBeInViewport()
    await page.waitForTimeout(500)
    await page.goBack()
    await expect(artist).toBeVisible()
    await expect(page.locator('[data-page]')).toHaveCount(1)

    // The tab itself starts at the top.
    await page.goto('/albums')
    const last = page.getByRole('list', { name: 'Albums' }).getByRole('link').last()
    await last.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await last.click()
    await expect(page).toHaveURL(/\/albums\/\d+$/)
    await page.waitForTimeout(500)
    await page
      .getByRole('navigation', { name: name === 'phone' ? 'Main' : 'Library views' })
      .getByRole('link', { name: 'Albums' })
      .click()
    await expect(page).toHaveURL(/\/albums$/)
    await expect(last).toBeAttached()
    await expect.poll(place).toBe(0)
  })

test.describe('phone keyboard', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a field in a sheet moves into a bar docked to the keyboard', async ({
    signedIn: page,
    request,
    token,
  }) => {
    const auth = { Authorization: `Bearer ${token}` }
    const albums = await (await request.get('/api/albums?limit=5', { headers: auth })).json()
    await page.goto(`/albums/${albums.items[0].id}`)
    await page.getByRole('button', { name: /^More/ }).first().tap()
    await page.getByRole('menuitem', { name: 'Edit tags' }).tap()
    await page.getByRole('menuitem', { name: 'Edit album…' }).tap()
    const dialog = page.getByRole('dialog')
    const genre = dialog.getByRole('combobox', { name: 'Genre' })
    await genre.scrollIntoViewIfNeeded()
    await page.waitForTimeout(500) // faded in
    const sheet = await dialog.boundingBox()
    await genre.tap()
    const bar = page.locator('.type-bar')
    await expect(bar.locator('span')).toHaveText('Genre')
    // The keyboard opens in steps, as on a phone: the page looks as it did meanwhile, and the
    // sheet behind neither moves nor shrinks. The bar fades in once, where it stays.
    const shown = () => bar.evaluate((el) => Number(getComputedStyle(el).opacity))
    const y = async () => (await bar.boundingBox())?.y
    const start = await y()
    for (const height of [820, 760, 640, 560, 500]) {
      await page.setViewportSize({ width: 390, height })
      expect(await y()).toBe(start)
      expect(await shown()).toBe(0)
      const now = await dialog.boundingBox()
      expect(now?.y).toBeCloseTo(sheet?.y ?? 0, 0)
      expect(now?.height).toBeCloseTo(sheet?.height ?? 0, 0)
    }
    await expect.poll(shown).toBe(1)
    // The page behind it is dark meanwhile.
    const dark = () => bar.evaluate((el) => getComputedStyle(el, '::backdrop').opacity)
    await expect.poll(dark).toBe('1')
    const bottom = async () => ((b) => (b ? b.y + b.height : 0))(await bar.boundingBox())
    await expect.poll(bottom).toBeCloseTo(500, 0)
    // The button beside Copy empties the field, and typing goes on.
    await genre.fill('Rock')
    await page.getByRole('button', { name: 'Clear Genre' }).tap()
    await expect(genre).toHaveValue('')
    await expect(genre).toBeFocused()
    await genre.pressSequentially('ro')
    const list = page.getByRole('listbox', { name: 'Suggestions' })
    await expect(list).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/screens/mobile-typing.png' })
    const box = await list.boundingBox()
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan((await genre.boundingBox())?.y ?? 0)
    // Chips: one row, on top of the bar.
    expect(box?.height).toBeLessThan(60)
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeCloseTo((await bar.boundingBox())?.y ?? 0, -1)
    await list.getByRole('option').first().tap()
    await expect(genre).not.toHaveValue('ro')
    await expect(genre).toBeFocused()
    // The page behind works: a tap on another field moves the bar to that one.
    await dialog.getByRole('combobox', { name: 'Album', exact: true }).tap()
    await expect(bar.locator('span')).toHaveText('Album')
    await expect.poll(shown).toBe(1)
    await page.screenshot({ path: 'test-results/screens/mobile-typing-next.png' })
    // Done, or a tap outside the dialog, only ends the typing: the dialog stays, with what was typed.
    await bar.getByRole('button', { name: 'Done' }).tap()
    await expect(bar).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await genre.tap()
    await expect(bar).toHaveCount(1)
    await page.touchscreen.tap(200, 20)
    await expect(bar).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect(genre).not.toHaveValue('ro')
    // The keyboard goes: the sheet follows the window again.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(300)
    await page.setViewportSize({ width: 390, height: 700 })
    await expect
      .poll(async () => ((b) => (b ? b.y + b.height : 0))(await dialog.boundingBox()))
      .toBeLessThanOrEqual(701)
    // A button behind the bar takes one tap, not one to close the bar first.
    await genre.tap()
    await expect(bar).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Close' }).tap()
    await expect(dialog).toHaveCount(0)
    await expect(bar).toHaveCount(0)
  })
})

test('a playlist opens by its picture growing into its contents; the details panel slides in and out', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const { items } = await (await request.get('/api/tracks?limit=3', { headers: auth })).json()
  const made = await request.post('/api/playlists', {
    headers: auth,
    data: { name: 'Grows', kind: 'manual', track_ids: items.map((t: { id: number }) => t.id) },
  })
  const { id } = await made.json()
  await page.goto('/playlists')
  const link = page.getByRole('list', { name: 'Playlists' }).getByRole('link', { name: /Grows/ })
  await expect(link).toBeVisible()
  // Every animation that ran, by what it moved.
  await page.evaluate(() => {
    const ran = new Set<string>()
    Object.assign(window, { ran })
    const next = () => {
      for (const a of document.getAnimations()) {
        const e = a.effect as KeyframeEffect
        ran.add(e.pseudoElement ?? (a as CSSAnimation).animationName ?? '')
      }
      requestAnimationFrame(next)
    }
    next()
  })
  const ran = (what: string, clear = false) =>
    page.evaluate(
      ([w, c]) => {
        const all = (window as unknown as { ran: Set<string> }).ran
        const has = all.has(w as string)
        if (c) all.clear()
        return has
      },
      [what, clear] as const,
    )
  const grows = '::view-transition-group(item)'
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/playlists/${id}$`))
  await expect(page.locator('[data-page]:not([hidden]) [data-hero]')).toBeVisible()
  await expect.poll(() => ran(grows)).toBe(true)
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'test-results/screens/playlist-page.png' })
  await ran('', true)
  await page.goBack()
  await expect(link).toBeVisible()
  await expect.poll(() => ran(grows)).toBe(true)

  // It comes from outside the window, which must not get a sideways scroll bar on any frame of it.
  // The main panel gives way in the same movement, with no overshoot.
  await page.evaluate(() => {
    const widths: number[] = []
    Object.assign(window, { widths })
    const look = () => {
      widths.push(Math.round(document.querySelector('main')?.getBoundingClientRect().width ?? 0))
      const f = document.querySelector('.grid-page')
      if (f && f.scrollWidth > f.clientWidth && getComputedStyle(f).overflowX !== 'hidden')
        Object.assign(window, { bar: true })
      requestAnimationFrame(look)
    }
    look()
  })
  const widths = async () => {
    await page.waitForTimeout(500)
    return page.evaluate(() => (window as unknown as { widths: number[] }).widths.splice(0))
  }
  const [open] = await widths()
  const steps = (all: number[]) => all.slice(1).map((w, i) => w - (all[i] ?? w))
  await page.getByRole('button', { name: 'Hide details panel' }).click()
  const wider = await widths()
  await expect(page.getByRole('complementary', { name: 'Details' })).toHaveCount(0)
  expect(new Set(wider).size).toBeGreaterThan(3)
  expect(steps(wider).every((d) => d >= 0)).toBe(true)
  expect(wider.at(-1)).toBe((open ?? 0) + 332) // the panel and the gap
  await page.getByRole('button', { name: 'Show details panel' }).click()
  const narrower = await widths()
  expect(new Set(narrower).size).toBeGreaterThan(3)
  expect(steps(narrower).every((d) => d <= 0)).toBe(true)
  expect(narrower.at(-1)).toBe(open)
  expect(await page.evaluate(() => 'bar' in window)).toBe(false)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/playlists/${id}`)
  await expect(page.locator('[data-hero]')).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: 'test-results/screens/playlist-page-phone.png' })
  expect(await axe(page)).toEqual([])
  await request.delete(`/api/playlists/${id}`, { headers: auth })
})

for (const mode of ['dark', 'light'] as const)
  test(`the Lively style, ${mode}: readable everywhere, and Classic brings the old look back`, async ({
    signedIn: page,
    setMode,
  }) => {
    test.slow() // a contrast check on seven pages
    await setMode(mode)
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    await openSection(page, 'Theme')
    const style = page.getByRole('radiogroup', { name: 'Style' })
    const around = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    const root = page.locator('html')
    await page.waitForLoadState('networkidle') // the saved theme is in
    const plainAround = await around()
    await style.getByRole('radio', { name: 'Lively' }).click()
    await expect(root).toHaveAttribute('data-look', 'lively')
    // Other colours on every press.
    const colours = () => root.evaluate((e) => e.style.cssText)
    const back = (selector: string) =>
      page
        .locator(selector)
        .filter({ visible: true })
        .first()
        .evaluate((e) => getComputedStyle(e).backgroundColor)
    for (let i = 0; i < 3; i++) {
      const before = await colours()
      await style.getByRole('radio', { name: 'Lively' }).click()
      await expect.poll(colours).not.toBe(before)
    }
    expect(await around()).toBe(plainAround) // the space around the panels is never coloured
    // Dark grey is the accent until another is picked; a press on Lively keeps the one picked.
    const accents = page.getByRole('radiogroup', {
      name: `${mode === 'dark' ? 'Dark' : 'Light'} mode accent`,
    })
    const blockAccent = () => root.evaluate((e) => e.style.getPropertyValue('--block-accent'))
    await expect(accents.getByRole('radio', { name: 'Dark Grey' })).toBeChecked()
    expect(await blockAccent()).toBe('#4F4F55')
    await accents.getByRole('radio', { name: 'Ultra Violet' }).click()
    await expect.poll(blockAccent).toBe('#7B2CFF')
    await style.getByRole('radio', { name: 'Lively' }).click()
    expect(await blockAccent()).toBe('#7B2CFF')
    await page.waitForTimeout(300)
    expect(await axe(page)).toEqual([])
    await accents.getByRole('radio', { name: 'Dark Grey' }).click()
    await expect.poll(blockAccent).toBe('#4F4F55')
    const plain = await back('main.grid-bg')
    await page.getByRole('checkbox', { name: 'Colour the main panel too' }).check()
    await expect.poll(() => back('main.grid-bg')).not.toBe(plain)
    await page.waitForTimeout(300) // the colours fade over
    expect(await axe(page)).toEqual([])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await axe(page)).toEqual([])
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 })
      for (const path of ['/albums', '/tracks', '/settings']) {
        await page.goto(path)
        await expect(root).toHaveAttribute('data-look', 'lively')
        await page.waitForLoadState('networkidle')
        const phone = width < 1024
        const colour = [
          await back(phone ? '[data-top-bar]' : 'main [data-browse-header]'),
          await back(phone ? '.grid-page' : 'main.grid-bg'),
          await back(phone ? '[data-bottom-bar] > .panel' : 'aside.panel'),
        ]
        expect(new Set(colour).size, colour.join()).toBe(3)
        expect(await axe(page), `${path} at ${width}`).toEqual([])
        await page.screenshot({
          path: `test-results/screens/lively-${mode}-${width}${path.replace('/', '-')}.png`,
        })
        if (path === '/settings') {
          const cards = await page
            .locator('main [data-tiles] > *')
            .evaluateAll((all) => all.map((e) => getComputedStyle(e).backgroundColor))
          expect(new Set(cards).size, cards.join()).toBe(1)
        }
        // In the player only play has a background, in the accent.
        if (!phone) {
          const player = page.getByRole('contentinfo', { name: 'Player' })
          const fill = (name: string) =>
            player
              .getByRole('button', { name, exact: true })
              .evaluate((e) => getComputedStyle(e).backgroundColor)
          expect(await fill('Play')).toBe('rgb(79, 79, 85)')
          for (const name of ['Shuffle', 'Previous', 'Next', 'Repeat off', 'Mute'])
            expect(await fill(name), name).toBe('rgba(0, 0, 0, 0)')
        }
        if (path === '/albums') {
          // Menus are in a colour of their own, and readable with the pointer on an item.
          await page
            .getByRole('list', { name: 'Albums' })
            .getByRole('link')
            .first()
            .click({ button: 'right' })
          await page.getByRole('menuitem', { name: 'Edit tags' }).hover()
          await expect(page.getByRole('menu')).toHaveCount(2)
          await page.waitForTimeout(700)
          const blocks = await root.evaluate((e) => {
            const probe = document.createElement('i')
            probe.style.color = 'var(--block-1)'
            e.append(probe)
            const c = getComputedStyle(probe).color
            probe.remove()
            return c
          })
          expect(await back('[role=menu]')).toBe(blocks)
          // Contrast only: Radix hides the page behind an open menu from screen readers by itself.
          const contrast = (await axe(page)).filter((v) => v.startsWith('color-contrast'))
          expect(contrast, `item menu at ${width}`).toEqual([])
          await page.screenshot({ path: `test-results/screens/lively-${mode}-${width}-item-menu.png` })
          await page.keyboard.press('Escape')
          await page.keyboard.press('Escape')
        }
        if (path !== '/tracks') continue
        // Classic's light grey, wide and on phones.
        expect(await back('[data-track-row]')).toBe(phone ? 'rgb(224, 222, 218)' : 'rgb(242, 240, 236)')
        // The menu's buttons are all in one colour.
        await page.getByRole('button', { name: /^Menu/ }).click()
        await page.waitForTimeout(600)
        const buttons = await page
          .locator('[data-app-menu] :is([data-tiles] > *, [data-menu-foot] .press, [role=radiogroup])')
          .evaluateAll((all) => all.map((e) => getComputedStyle(e).backgroundColor))
        expect(buttons.length).toBeGreaterThan(6)
        expect(new Set(buttons).size, buttons.join()).toBe(1)
        expect(await axe(page), `menu at ${width}`).toEqual([])
        await page.screenshot({ path: `test-results/screens/lively-${mode}-${width}-menu.png` })
        await page.keyboard.press('Escape')
      }
    }
    // On the plain panel a row still stands out.
    await page.setViewportSize({ width: 1280, height: 844 })
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    await openSection(page, 'Theme')
    await page.getByRole('checkbox', { name: 'Colour the main panel too' }).uncheck()
    await expect.poll(() => back('main.grid-bg')).toBe(plain)
    await page.keyboard.press('Escape')
    await page
      .getByRole('button', { name: 'Back' })
      .or(page.getByRole('link', { name: 'Krill' }))
      .first()
      .click()
    await page.getByRole('link', { name: 'Tracks', exact: true }).first().click()
    expect(await back('[data-track-row]')).not.toBe(await back('main.grid-bg'))
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: `test-results/screens/lively-${mode}-plain-tracks.png` })
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Appearance' }).click()
    await openSection(page, 'Theme')
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/ui.theme') && r.ok(),
    )
    await style.getByRole('radio', { name: 'Classic' }).click()
    await expect(root).toHaveAttribute('data-look', 'classic')
    await saved
    await setMode('dark')
  })

test('the profile grows out of the menu; version history and Ko-fi in Settings', async ({
  signedIn: page,
}) => {
  await page.goto('/albums')
  await page.getByRole('button', { name: 'Menu' }).click()
  const transitions = page.evaluate(
    () =>
      new Promise((done) => {
        const start = document.startViewTransition.bind(document)
        document.startViewTransition = ((...a: Parameters<typeof start>) => {
          done(document.documentElement.dataset.growing !== undefined)
          return start(...a)
        }) as typeof document.startViewTransition
      }),
  )
  await page.getByRole('link', { name: new RegExp(USERNAME) }).click()
  expect(await transitions).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Profiles and Sign-In' })).toBeVisible()
  await expect(page.locator('html')).not.toHaveAttribute('data-growing')
  await page.keyboard.press('Escape')

  await expect(page.getByRole('link', { name: 'Donate on Ko-fi' })).toHaveAttribute(
    'href',
    'https://ko-fi.com/krillfm',
  )
  await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
    'href',
    'https://krillfm.cc/privacy',
  )
  await page.getByRole('button', { name: 'Version History' }).click()
  const history = page.getByRole('dialog', { name: 'Version History' })
  await history.getByText('Added').first().click()
  await expect(history.getByRole('listitem').first()).toBeVisible()
  expect(await axe(page)).toEqual([])
})

// They go to Krill's website, never to the server in use; a pretend one here.
test('a feature request is sent, and one that fails keeps its text', async ({ signedIn: page }) => {
  let sent: unknown
  let status = 502
  await page.route('https://krillfm.cc/api/request', async (r) => {
    if (r.request().method() === 'POST') sent = r.request().postDataJSON()
    await r.fulfill({ status, json: status === 200 ? { ok: true } : { error: 'Not sent.' } })
  })
  await page.goto('/settings#suggest-a-feature')
  const dialog = page.getByRole('dialog', { name: 'Feature Requests' })
  const text = dialog.getByRole('textbox')
  await text.fill('Please add a sleep timer')
  const send = dialog.getByRole('button', { name: /^Send/ })
  await send.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(text).toHaveValue('Please add a sleep timer')
  expect(await axe(page)).toEqual([])
  status = 200
  await send.click()
  await expect(text).toHaveValue('')
  expect(sent).toEqual({
    text: 'Please add a sleep timer',
    app: expect.stringMatching(/^Krill \S+ \(Browser\)$/),
  })
})

test('the genre rule goes by the user’s own list or MusicBrainz’s', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const add = await request.post('/api/vocab', { data: { kind: 'genre', name: 'Krillcore' }, headers: auth })
  const flagged = async () =>
    (
      await (
        await request.post('/api/library/album-flags', {
          data: { rules: ['genre_not_listed'] },
          headers: auth,
        })
      ).json()
    ).length as number
  const before = await flagged()
  try {
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await page.getByRole('heading', { name: 'Genres, Moods and Styles' }).click()
    const terms = page.getByRole('list', { name: 'genre list' })
    await expect(terms).toContainText('Krillcore')
    const list = page.getByRole('radiogroup', { name: 'Genre list' })
    await expect(list.getByRole('radio', { name: 'Your own list' })).toBeChecked()
    await list.getByRole('radio', { name: 'MusicBrainz’s list' }).click()
    // Nothing uses it, and that list is not the user's to change.
    await expect(terms).not.toContainText('Krillcore')
    // All of MusicBrainz's genres, used or not, and a search through them.
    await expect.poll(() => terms.getByRole('listitem').count()).toBeGreaterThan(2000)
    const search = page.getByRole('searchbox', { name: 'Search genres' })
    await search.fill('goa tr')
    await expect(terms.getByRole('listitem')).toHaveText(['Goa Trance'])
    await search.fill('no such genre')
    await expect(page.getByText('No genre matches.')).toBeVisible()
    await search.fill('')
    await expect(page.getByRole('textbox', { name: 'New genre' })).toHaveCount(0)
    // The test library's plain genres are all MusicBrainz's.
    await expect.poll(flagged).toBeLessThan(before)
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/genre-list.png' })
    await page.reload()
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await page.getByRole('heading', { name: 'Genres, Moods and Styles' }).click()
    await expect(list.getByRole('radio', { name: 'MusicBrainz’s list' })).toBeChecked()
    // Every genre box suggests from it: a station's and a track's.
    await page.goto('/radio')
    await page.getByRole('button', { name: 'Add station' }).first().click()
    await page.getByRole('button', { name: 'Enter a stream address instead' }).click()
    const suggestions = page.getByRole('listbox', { name: 'Suggestions' })
    await page.getByRole('combobox', { name: 'Genres' }).fill('goa tr')
    await expect(suggestions.getByRole('option')).toHaveText(['Goa Trance'])
    const first = await request.post('/api/tracks/query', { data: { limit: 1 }, headers: auth })
    await page.goto(`/tracks/${(await first.json()).items[0].id}`)
    const genre = page.getByRole('combobox', { name: 'Genre' })
    await genre.fill('oa tran') // anywhere in the name
    await expect(suggestions.getByRole('option')).toHaveText(['Goa Trance'])
    await genre.fill('') // the list itself
    await expect(suggestions.getByRole('option')).toHaveCount(200)
    await genre.fill('krillcor') // in the user's own list only
    await expect(suggestions).toHaveCount(0)
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Library', exact: true }).click()
    await page.getByRole('heading', { name: 'Genres, Moods and Styles' }).click()
    await list.getByRole('radio', { name: 'Your own list' }).click()
    await expect(terms).toContainText('Krillcore')
    await expect.poll(flagged).toBe(before)
  } finally {
    await request.delete('/api/me/settings/ui.genre_list', { headers: auth })
    await request.delete(`/api/vocab/${(await add.json()).id}`, { headers: auth })
  }
})
