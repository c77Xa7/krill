import { axe, expect, test } from './fixtures'

// Album share links (docs/share-links.md): off by default, a link opens one album without a
// login, and a revoked link is gone.
test('share an album, play it from the link without signing in, then revoke it', async ({
  signedIn: page,
  browser,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const albums = page.getByRole('main').getByRole('list', { name: 'Albums' })

  // Off by default: no Share link item.
  await page.goto('/albums')
  await albums.getByRole('listitem').first().click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Edit tags' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Share link…' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto('/settings#shared-links')
  await page.getByRole('checkbox', { name: /Album share links/ }).check()
  await expect(page.getByLabel('Public address (optional)')).toBeVisible()

  // The menu item follows the setting, which the app loads when it starts.
  const loaded = page.waitForResponse((r) => r.url().endsWith('/api/share/settings'))
  await page.goto('/albums')
  await loaded
  await albums.getByRole('listitem').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Share link…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Share Link' })
  await expect(dialog).toContainText('Only share music you may share.')
  await expect(dialog.getByLabel('Expires after')).toHaveValue('7')
  await dialog.getByLabel('View limit (visits, optional)').fill('5')
  await dialog.getByRole('checkbox', { name: /as a ZIP/ }).check()
  await dialog.getByLabel('ZIP limit (downloads, optional)').fill('1')
  expect(await axe(page)).toEqual([])
  await dialog.getByRole('button', { name: 'Create link' }).click()
  const url = await dialog.getByLabel('Link').inputValue()
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{22}$/)
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()

  // A visitor with no Krill session.
  const visitor = await browser.newPage()
  await visitor.goto(url)
  const tracks = visitor.getByRole('list', { name: 'Tracks' }).getByRole('button')
  await expect(tracks.first()).toContainText('Original')
  await tracks.first().click()
  await expect(tracks.first()).toHaveAttribute('aria-current', 'true')
  await expect
    .poll(() => visitor.locator('#player').evaluate((a: HTMLAudioElement) => a.currentSrc))
    .toMatch(/\/s\/[A-Za-z0-9_-]{22}\/t\/\d+$/)

  // One button for the whole album, as in the app: it follows the player.
  const paused = () => visitor.locator('#player').evaluate((a: HTMLAudioElement) => a.paused)
  await visitor.getByRole('button', { name: 'Pause', exact: true }).click()
  await expect.poll(paused).toBe(true)
  await visitor.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(visitor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  expect(await paused()).toBe(false)
  await visitor.reload()
  await visitor.getByRole('button', { name: 'Play', exact: true }).click()
  await expect(tracks.first()).toHaveAttribute('aria-current', 'true')

  // The whole album as a ZIP, once.
  const saved = visitor.waitForEvent('download')
  await visitor.getByRole('link', { name: 'Download album (ZIP)' }).click()
  expect((await saved).suggestedFilename()).toMatch(/\.zip$/)
  expect(await (await saved).failure()).toBeNull()
  await visitor.reload()
  await expect(visitor.getByText('downloaded as often as allowed')).toBeVisible()
  await expect(visitor.getByRole('link')).toHaveCount(0)

  await page.goto('/settings#shared-links')
  await page.getByText('Links made so far').click() // folded away until opened
  const list = page.getByRole('list', { name: 'Shared links' })
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(list).toContainText('1 of 5 views') // one visitor, however often they reload
  await expect(list).toContainText('1 of 1 ZIP')
  await list.getByRole('button', { name: /^Revoke/ }).click()
  await expect(list).toContainText('revoked')
  expect((await visitor.goto(url))?.status()).toBe(404)
  await visitor.close()

  // Off again for the other tests.
  await request.put('/api/share/settings', { headers: auth, data: { enabled: false, public_url: '' } })
})
