import { axe, expect, openSection, openView, test } from './fixtures'

// Crossfade, lyrics and biographies from outside, and virtual tags (decisions 236 to 239).
test('a virtual tag is a column that sorts and filters', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  await openView(page, 'Columns')
  await page.getByRole('button', { name: 'Virtual tags…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Virtual Tags' })
  await dialog.getByLabel('Name').fill('Artist and year')
  await dialog.getByLabel('Pattern').fill('{artist')
  await expect(dialog.getByRole('status')).toContainText('with at least one {tag}')
  await dialog.getByLabel('Pattern').fill('{albumartist|artist}[ in {year}]')
  await expect(dialog.getByRole('list', { name: 'Examples' })).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/virtual-tags.png' })
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(dialog.getByRole('list', { name: 'Your virtual tags' })).toContainText('Artist and year')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Sort by Artist and year' }).click()
  const header = page.getByRole('columnheader', { name: /Artist and year/ })
  await expect(header).toHaveAttribute('aria-sort', 'ascending')
  await page.getByRole('button', { name: /^Artist and year: sort and filter/ }).click()
  const menu = page.getByRole('dialog', { name: 'Artist and year column' })
  const value = menu.getByRole('checkbox', { name: / in \d{4}/ }).first()
  await expect(value).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await page.screenshot({ path: 'test-results/screens/virtual-column.png' })

  await openView(page, 'Columns')
  await page.getByRole('button', { name: 'Virtual tags…' }).click()
  await dialog.getByRole('button', { name: 'Remove Artist and year' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(header).toBeHidden()
})

test('an artist page shows the biography and similar artists', async ({ signedIn: page, request, token }) => {
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  await openSection(page, 'Lyrics and Artists')
  const online = page.getByRole('checkbox', { name: /^Biographies and similar artists/ })
  await expect(online).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: /^Find lyrics online/ })).not.toBeChecked()

  const auth = { Authorization: `Bearer ${token}` }
  const artists = await (await request.get('/api/artists?limit=10', { headers: auth })).json()
  const [me, other] = artists.items
  // Never the real services.
  await page.route('**/api/artists/*/about', (r) =>
    r.fulfill({
      json: {
        biography: { text: 'They are made up for a test. '.repeat(40), url: 'https://en.wikipedia.org/' },
        similar: [
          { name: other.name, artist_id: other.id },
          { name: 'Somebody Else', artist_id: null },
        ],
      },
    }),
  )
  await page.goto(`/artists/${me.id}`)
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(page.getByRole('region', { name: 'Similar Artists' })).toContainText('Somebody Else')
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(400)
    expect(await axe(page)).toEqual([])
    await page.getByRole('region', { name: 'Similar Artists' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: `test-results/screens/artist-about-${width}.png` })
  }
  await page.getByRole('link', { name: other.name, exact: true }).last().click()
  await expect(page).toHaveURL(new RegExp(`/artists/${other.id}$`))
})

test('crossfades into a track of another album', async ({ signedIn: page }) => {
  await page.addInitScript(() => {
    const fades: [number, number, number][] = []
    Object.assign(window, { fades })
    const real = AudioParam.prototype.setValueCurveAtTime
    AudioParam.prototype.setValueCurveAtTime = function (values, at, duration) {
      fades.push([at, duration, values[0] as number])
      return real.call(this, values, at, duration)
    }
  })
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Playback and Streaming' }).click()
  await openSection(page, 'Playback')
  await page.getByLabel('Crossfade').selectOption('2')
  await page.screenshot({ path: 'test-results/screens/crossfade.png' })
  await page.goto('/tracks')
  // By title, so that neighbours come from different albums.
  await page.getByRole('button', { name: 'Sort by Title' }).click()
  const row = page.getByTestId('tracks-scroll').getByRole('row').nth(3)
  await expect(row).toBeVisible()
  await row.dblclick()
  const title = () => page.evaluate(() => navigator.mediaSession.metadata?.title ?? '')
  await expect.poll(title).not.toBe('')
  const first = await title()
  const fades = () => page.evaluate(() => (window as unknown as { fades: number[][] }).fades)
  await expect.poll(async () => (await fades()).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  const [up, down] = await fades()
  expect(up.slice(0, 2)).toEqual(down.slice(0, 2)) // both over the same seconds
  expect([up[2], down[2]]).toEqual([0, 1])
  await expect.poll(title, { timeout: 15_000 }).not.toBe(first)
  await expect(
    page.getByRole('contentinfo', { name: 'Player' }).getByRole('button', { name: 'Pause' }),
  ).toBeVisible()
})
