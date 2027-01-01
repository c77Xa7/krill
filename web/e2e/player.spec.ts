import { axe, expect, test } from './fixtures'

// M6: play an album, see it play, reorder the queue, and find the play in Recently played.
test('play an album, control it, reorder the queue', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const albums = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
  const album = albums.items.find((a: { track_count: number }) => a.track_count >= 4)
  await page.goto(`/albums/${album.id}`)
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Play “/ })
    .click()

  const bar = page.getByRole('contentinfo', { name: 'Player' })
  await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible()
  await expect(bar.getByText(/Original · /)).toBeVisible()
  // Time moves: the audio really plays.
  const seek = bar.getByRole('slider', { name: 'Seek' })
  await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(0.5)

  // OS media controls see the track.
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title ?? '')).not.toBe('')
  expect(await page.evaluate(() => navigator.mediaSession.playbackState)).toBe('playing')

  // The first clip passed half way, so the server counted a play.
  await expect
    .poll(async () => (await (await request.get('/api/plays', { headers: auth })).json()).items.length, {
      timeout: 10_000,
    })
    .toBeGreaterThan(0)
  await bar.getByRole('button', { name: 'Pause' }).click()
  await expect(bar.getByRole('button', { name: 'Play', exact: true })).toBeVisible()

  // Queue tab: reorder with the keyboard.
  await page.getByRole('tab', { name: 'Queue' }).click()
  const queue = page.getByRole('list', { name: 'Queue' })
  const titles = () => queue.getByRole('listitem').allTextContents()
  const before = await titles()
  expect(before.length).toBeGreaterThanOrEqual(3)
  await queue.getByRole('button', { name: /, position 2$/ }).focus()
  const announced = (text: string) => expect(page.getByText(text, { exact: true })).toBeAttached()
  await page.keyboard.press('Space')
  await announced('Over position 2.')
  await page.keyboard.press('ArrowDown')
  await announced('Over position 3.')
  await page.keyboard.press('Space')
  await expect.poll(titles).toEqual([before[0], before[2], before[1], ...before.slice(3)])
  expect(await axe(page)).toEqual([])

  // Next moves the current item on; the Lyrics tab answers for the new track.
  const now = queue.locator('li[aria-current="true"]')
  const was = await now.textContent()
  await bar.getByRole('button', { name: 'Next' }).click()
  await expect(now).not.toHaveText(was ?? '')
  await page.getByRole('tab', { name: 'Lyrics' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Lyrics' })).toBeVisible()

  await page.screenshot({ path: 'test-results/screens/player.png' })
})

test('now playing view', async ({ signedIn: page }) => {
  await page.goto('/now-playing')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Now Playing')
  await page.waitForLoadState('networkidle') // the saved theme is in
  expect(await axe(page)).toEqual([])
})
