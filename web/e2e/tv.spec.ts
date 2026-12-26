import { axe, expect, test } from './fixtures'

// Decision 211: the Android app on a TV, used with a remote: arrows, OK and Back only.
test('a remote reaches the albums, plays a track and gets back out', async ({ signedIn: page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/albums')
  const albums = page.locator('main a[href^="/albums/"]')
  await expect(albums.first()).toBeVisible()
  await page.evaluate(
    async (tv) => ((await import(tv)) as { startTv: () => void }).startTv(),
    '/src/lib/tv.ts',
  )
  const press = async (...keys: string[]) => {
    for (const k of keys) await page.keyboard.press(k)
  }

  await press('ArrowDown') // nothing has the focus yet
  await expect(page.getByRole('link', { name: 'Albums', exact: true })).toBeFocused()
  await press('ArrowDown')
  await expect(albums.first()).toBeFocused()
  await press('ArrowRight')
  await expect(albums.nth(1)).toBeFocused()
  await press('ArrowLeft', 'Enter')
  await expect(page).toHaveURL(/\/albums\/\d+/)

  await expect(page.locator('tbody tr:visible').first()).toBeVisible()
  await press('ArrowDown', 'ArrowDown') // the open tab, then the album's buttons
  for (let i = 0; i < 6 && !(await page.evaluate(() => document.activeElement?.matches('tbody tr'))); i++)
    await press('ArrowRight')
  expect(await page.evaluate(() => document.activeElement?.matches('tbody tr'))).toBe(true)
  await press('Enter')
  const player = page.getByRole('contentinfo', { name: 'Player' })
  await expect(player.getByRole('button', { name: 'Pause' })).toBeVisible()

  // Down past the last track is the player; its sliders do not hold the focus.
  for (let i = 0; i < 30 && !(await page.evaluate(() => !!document.activeElement?.closest('footer'))); i++)
    await press('ArrowDown')
  const volume = player.getByRole('slider', { name: 'Volume' })
  await volume.focus()
  await press('ArrowUp')
  await expect(volume).not.toBeFocused()
  expect(await axe(page)).toEqual([])
})
