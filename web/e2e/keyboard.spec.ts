import { expect, openView, searchPage, test } from './fixtures'

test('command menu: search and jump with the keyboard only', async ({ signedIn: page }) => {
  await page.goto('/albums')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.keyboard.press('Control+k')
  const input = page.getByPlaceholder(/Search tracks, albums/)
  await expect(input).toBeFocused()
  await input.fill('settings')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings')
})

test('tracks table: arrow keys move, Enter opens the track', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  const rows = page.locator('tbody tr[data-index]')
  await expect(rows.first()).toContainText(/\S/)
  await rows.first().click()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('tbody tr[data-index="1"]')).toBeFocused()
  // The context panel follows the focused row.
  await expect(page.getByRole('tabpanel', { name: 'Info' }).getByRole('link').first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/tracks\/\d+$/)
})

test('tracks: filter from the round filter button, then search live', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  await openView(page, 'Filter')
  await page.getByRole('combobox', { name: 'Field' }).selectOption('format')
  await page.getByRole('combobox', { name: 'Condition' }).selectOption('eq')
  await page.getByRole('textbox', { name: 'Value' }).fill('flac')
  await expect(page.locator('tbody tr[data-index]').first()).toContainText('FLAC')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /^View options ?, 1 on$/ })).toBeVisible()

  // Local search slides open to the left of its button; Escape clears and closes it.
  const rows = page.locator('tbody tr[data-index]')
  const before = await page.getByRole('heading', { level: 1 }).textContent()
  await searchPage(page, 'Search tracks')
  const box = page.getByRole('searchbox', { name: 'Search tracks' })
  await expect(box).toBeFocused()
  await box.fill('zzzz-nothing-matches')
  await expect(rows).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(box).toHaveValue('')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(before ?? '')
})

test('command menu finds tabs and settings sections', async ({ signedIn: page }) => {
  await page.goto('/albums')
  await searchPage(page, 'Search everything')
  const input = page.getByPlaceholder(/Search tracks, albums/)
  await input.fill('bitrate')
  await page.getByRole('option', { name: /Transcoding/ }).click()
  await expect(page).toHaveURL(/\/settings#transcoding$/)
  await expect(page.getByRole('dialog', { name: 'Playback and Streaming' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.keyboard.press('Control+k')
  await input.fill('new releases')
  await page.getByRole('option', { name: 'New Releases', exact: true }).click()
  await expect(page).toHaveURL(/\/new-releases$/)
})

test('columns: hide a column and keep it hidden after reload', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  await expect(page.getByRole('button', { name: 'Sort by Genre' })).toBeVisible()
  await openView(page, 'Columns')
  await page.getByRole('button', { name: 'Hide Genre' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Sort by Genre' })).toHaveCount(0)
  await page.waitForTimeout(800) // the layout saves after a short pause
  await page.reload()
  await expect(page.getByRole('button', { name: 'Sort by Title' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sort by Genre' })).toHaveCount(0)
  await openView(page, 'Columns')
  await page.getByRole('button', { name: 'Reset' }).click()
})
