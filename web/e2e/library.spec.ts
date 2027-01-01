import { axe, expect, openSection, openView, test } from './fixtures'

// Library redesign: Albums first, one header row, icon-only filter and sort, art size slider,
// field placement, album in the Info panel, collapsible sidebar, settings as dialogs.
test('albums view: default, filter, sort, size, fields and Info', async ({ signedIn: page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/albums$/)
  const tabs = page.getByRole('navigation', { name: 'Library views' }).getByRole('link')
  await expect(tabs).toHaveText([
    'Albums',
    'Artists',
    'Labels',
    'Tracks',
    'Playlists',
    'Radio',
    'Mixes',
    'New Releases',
  ])

  const grid = page.getByRole('main').getByRole('list').first()
  await expect(grid.getByRole('listitem').first()).toBeVisible()

  // The art size slider, in Grid options, drives the grid's column width.
  await openView(page, 'Grid options')
  await page.getByRole('slider', { name: 'Album art size' }).fill('300')
  // Spacing and the fields fold away until opened (they stay open while the app runs).
  await page.getByRole('button', { name: 'Spacing', exact: true }).click()
  await page.getByRole('button', { name: 'Show on each album' }).click()
  await expect(grid).toHaveAttribute('style', /--grid-size: 300px/)

  // Format as a pill on the cover.
  await page
    .getByRole('radiogroup', { name: 'Format', exact: true })
    .getByRole('radio', { name: 'Pill' })
    .click()
  // Bottom-right corner, bold, moved above Genre; wider spacing between covers.
  await page.getByRole('combobox', { name: 'Format corner' }).selectOption('br')
  await page.getByRole('button', { name: 'Format bold' }).click()
  await expect(page.getByRole('button', { name: 'Format bold' })).toHaveAttribute('aria-pressed', 'true')
  // An accent-coloured pill, and Genre as text on the same line as Year.
  await page.getByRole('combobox', { name: 'Format pill colour' }).selectOption('accent')
  await page
    .getByRole('radiogroup', { name: 'Genre', exact: true })
    .getByRole('radio', { name: 'Text' })
    .click()
  await page.getByRole('button', { name: 'Genre on the same line' }).click()
  await page.getByRole('button', { name: 'Move Format up' }).click()
  await page.getByRole('radiogroup', { name: 'Spacing' }).getByRole('radio', { name: '32' }).click()
  await page.keyboard.press('Escape')
  await expect(grid).toHaveAttribute('style', /--grid-gap: 32px/)
  const first = grid.getByRole('listitem').first()
  const pill = first.getByText(/^(FLAC|MP3|M4A|OGG|OPUS|WAV)$/)
  await expect(pill).toHaveClass(/font-bold/)
  await expect(pill).toHaveAttribute('style', /var\(--krill-accent\)/)
  await expect(grid.locator('p', { hasText: /^\d{4} · \S/ }).first()).toBeVisible()
  const item = await first.boundingBox()
  const at = await pill.boundingBox()
  // The cover is the item's top 160px or more: the pill sits on its lower half.
  expect((at?.y ?? 0) - (item?.y ?? 0)).toBeGreaterThan(100)

  // Filter by any track field.
  await openView(page, 'Filter')
  await page.getByRole('combobox', { name: 'Field' }).selectOption('title')
  await page.getByRole('combobox', { name: 'Condition' }).selectOption('starts_with')
  await page.getByRole('textbox', { name: 'Value' }).fill('Overture')
  await page.keyboard.press('Escape')
  await expect(grid.getByRole('listitem')).toHaveCount(1)
  await expect(grid).toContainText('Two Sides')
  await openView(page, 'Filter')
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await page.keyboard.press('Escape')

  // Sort by year, descending.
  await openView(page, 'Sort')
  await page.getByRole('menuitemradio', { name: 'Year' }).click()
  await page.getByRole('button', { name: /^View options/ }).click()
  await expect(page.getByRole('menuitem', { name: /^Sort/ })).toContainText('Year')
  await page.keyboard.press('Escape')
  expect(await axe(page)).toEqual([])

  // Clicking an album shows it in the Info panel.
  await grid.getByRole('link').first().click()
  await expect(page).toHaveURL(/\/albums\/\d+$/)
  const info = page.getByRole('tabpanel', { name: 'Info' })
  await expect(info.getByRole('button', { name: 'Edit album tags' })).toBeVisible()
  await page.locator('tbody tr').first().click()
  await expect(info.getByRole('button', { name: 'Open full tag editor' })).toBeVisible()
})

test('header menu, hidden details panel and settings as dialogs', async ({ signedIn: page }) => {
  await page.goto('/albums')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Albums')
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden()

  // The header shows the wordmark, not the tab's name, and ends with the assistant, the
  // menu and the details panel's button, which stays there with the panel open.
  await expect(page.getByRole('heading', { level: 1 })).toHaveClass(/\bsr-only\b/)
  await expect(page.getByRole('main').getByRole('link', { name: 'Krill, go to the library' })).toBeVisible()
  for (const path of ['/albums', '/radio']) {
    await page.goto(path)
    const buttons = await page.locator('[data-browse-header]').getByRole('button').all()
    const names = await Promise.all(buttons.slice(-3).map((b) => b.getAttribute('aria-label')))
    expect(names).toEqual(['Assistant', 'Menu', 'Hide details panel'])
  }
  await page.goto('/albums')

  // The menu: colour mode, two rows of three, then the signed-in user with sign-out, and Settings.
  await page.getByRole('button', { name: 'Menu' }).click()
  const menu = page.getByRole('dialog')
  for (const name of ['Health', 'Tidy Values', 'Downloads'])
    await expect(menu.getByRole('link', { name })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Rescan', exact: true })).toBeVisible()
  await expect(menu.getByRole('radiogroup', { name: 'Colour mode' })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Sign out' })).toBeVisible()
  await menu.getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(menu).toBeHidden()

  // The details panel's button stays right of all others in the page's header.
  await page.getByRole('button', { name: 'Hide details panel' }).click()
  const show = page.getByRole('button', { name: 'Show details panel' })
  await expect(page.locator('[data-browse-header]').getByRole('button').last()).toHaveAccessibleName(
    'Show details panel',
  )
  const main = await page.getByRole('main').boundingBox()
  const box = await show.boundingBox()
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeGreaterThan((main?.x ?? 0) + (main?.width ?? 0) - 40)
  await show.click()
  await expect(page.getByRole('tabpanel', { name: 'Info' })).toBeVisible()

  // Jobs and History are reached from Settings' area cards.
  for (const [area, links] of [['Backups and Logs', ['Jobs', 'History']]] as const) {
    await page.getByRole('button', { name: area, exact: true }).click()
    for (const name of links) {
      await expect(page.getByRole('dialog', { name: area }).getByRole('link', { name })).toBeVisible()
    }
    await page.keyboard.press('Escape')
  }

  await page.getByRole('button', { name: /^Appearance/ }).click()
  await openSection(page, 'Theme')
  await expect(
    page.getByRole('dialog', { name: 'Appearance' }).getByRole('radiogroup', { name: 'Colour mode' }),
  ).toBeVisible()
  // Back returns from a section to the grid.
  await page
    .getByRole('dialog', { name: 'Appearance' })
    .getByRole('button', { name: 'Back to Settings' })
    .click()
  await expect(page.getByRole('dialog', { name: 'Appearance' })).toBeHidden()
  await page.getByRole('button', { name: 'File Management', exact: true }).click()
  await openSection(page, 'Organising and Suggestions')
  await page.getByRole('button', { name: 'Field names' }).click()
  const names = page.getByRole('dialog', { name: 'Field Names' })
  await expect(names.getByRole('rowheader', { name: '{albumartist}' })).toBeVisible()
  expect(await axe(page)).toEqual([])
})

test('an artist page flows its albums beside the picture and details, then below', async ({
  signedIn: page,
}) => {
  await page.goto('/artists')
  await page
    .getByRole('main')
    .getByRole('link', { name: /Test Tones/ })
    .first()
    .click()
  const info = page.getByText('2 albums · 9 tracks').filter({ visible: true })
  const first = page.getByRole('list', { name: 'Albums' }).getByRole('listitem').first()
  await expect(first).toBeVisible()
  const i = await info.boundingBox()
  const f = await first.boundingBox()
  if (!i || !f) throw new Error('Not laid out')
  expect(f.x).toBeGreaterThan(i.x + i.width)
  expect(f.y).toBeLessThan(i.y + i.height)
  expect(await axe(page)).toEqual([])
})
