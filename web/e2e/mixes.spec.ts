import { axe, expect, openView, searchPage, test } from './fixtures'

// The Mixes tab's two views. The Feed talks to a pretend SoundCloud (scripts/mock_soundcloud.py)
// that e2e_server.py plugs in, so this never reaches the network.
test('connect SoundCloud, follow an account, and save an upload from the Feed', async ({
  signedIn: page,
}) => {
  // No SoundCloud app yet: Mixes shows Saved alone, with no Feed to switch to.
  await page.goto('/mixes?view=feed')
  const views = page.getByRole('radiogroup', { name: 'Mixes view' })
  await expect(page.getByRole('list', { name: 'Mixes' }).or(page.getByText('No mixes yet'))).toBeVisible()
  await expect(views).toHaveCount(0)

  await page.goto('/settings#soundcloud')
  const settings = page.getByRole('dialog', { name: 'Apps and Services' })
  await settings.getByLabel('Client ID').fill('e2e-client-id')
  await settings.getByLabel('Client secret').fill('e2e-client-secret')
  await settings
    .getByRole('region', { name: 'SoundCloud' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await expect(settings).toContainText('secret ending in cret')
  await expect(settings.getByLabel('Client secret')).toHaveValue('')
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')

  await page.goto('/mixes?view=feed')
  await expect(views.getByRole('radio', { name: 'Feed' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('heading', { name: 'Follow a SoundCloud Account' })).toBeVisible()
  await page.getByLabel('SoundCloud profile address or username').fill('https://soundcloud.com/e2e-dj')
  await page.getByRole('button', { name: 'Follow', exact: true }).click()

  // Following reads the account's uploads in a job; the Feed shows them when it ends.
  const feed = page.getByRole('list', { name: 'Feed' })
  const upload = feed.getByRole('listitem').filter({ hasText: 'Night Drive' })
  await expect(upload).toBeVisible({ timeout: 15_000 })
  await expect(upload.getByRole('link', { name: /Night Drive/ })).toHaveAttribute(
    'href',
    'https://soundcloud.com/e2e-dj/night-drive',
  )
  await expect(feed.getByRole('listitem')).toHaveCount(2)
  await expect(upload).toContainText('E2E DJ')

  await page.getByRole('button', { name: 'Followed accounts' }).click()
  const follows = page.getByRole('dialog', { name: 'Followed Accounts' })
  await expect(follows.getByRole('list', { name: 'Followed accounts' })).toContainText('E2E DJ')
  await expect(follows).toContainText('2 uploads')
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')

  await searchPage(page, 'Search the feed')
  await page.getByRole('searchbox', { name: 'Search the feed' }).fill('sunday')
  await expect(feed.getByRole('listitem')).toHaveCount(1)
  await page.getByRole('searchbox', { name: 'Search the feed' }).press('Escape')
  await expect(feed.getByRole('listitem')).toHaveCount(2)

  await openView(page, 'Filter')
  await page.getByRole('textbox', { name: 'Value' }).fill('night')
  await expect(feed.getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear filter' }).click()
  await page.keyboard.press('Escape')
  await expect(feed.getByRole('listitem')).toHaveCount(2)

  await upload.getByRole('link').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Save to Saved mixes' }).click()
  await expect(upload).toContainText('Saved')
  expect(await axe(page)).toEqual([])

  // Saved: the same grid, the new mix with the account as its DJ. The view is remembered.
  await views.getByRole('radio', { name: 'Saved' }).click()
  const mix = page
    .getByRole('list', { name: 'Mixes' })
    .getByRole('listitem')
    .filter({ hasText: 'Night Drive' })
  await expect(mix).toContainText('E2E DJ')
  await expect(mix).toContainText('SoundCloud')
  await page.getByRole('navigation', { name: 'Library views' }).getByRole('link', { name: 'Albums' }).click()
  await page.getByRole('navigation', { name: 'Library views' }).getByRole('link', { name: 'Mixes' }).click()
  await expect(views.getByRole('radio', { name: 'Saved' })).toHaveAttribute('aria-checked', 'true')
  expect(await axe(page)).toEqual([])
})
