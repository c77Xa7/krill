import { axe, expect, test } from './fixtures'

// M9: transcoding is off by default, and once on, badges and queue icons appear exactly on the
// tracks that are transcoded: the FLAC (lossless) one, never the 128 kbps MP3.
test('badges and queue icons appear exactly when transcoding', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const q = await (
    await request.post('/api/tracks/query', { headers: auth, data: { limit: 500, with_total: false } })
  ).json()
  const flac = q.items.find((t: { format: string }) => t.format === 'flac')
  const mp3 = q.items.find((t: { format: string }) => t.format === 'mp3')
  const created = await request.post('/api/playlists', { headers: auth, data: { name: 'E2E transcode' } })
  expect(created.ok()).toBeTruthy()
  const list = await created.json()
  await request.post(`/api/playlists/${list.id}/tracks`, {
    headers: auth,
    data: { track_ids: [flac.id, mp3.id] },
  })

  const bar = page.getByRole('contentinfo', { name: 'Player' })
  const queue = page.getByRole('list', { name: 'Queue' })
  const icons = queue.getByTestId('transcode-icon')
  async function showQueue() {
    await page.goto(`/playlists/${list.id}`)
    await page.getByRole('tab', { name: 'Queue' }).click()
  }
  async function playList() {
    await showQueue()
    await page.getByRole('button', { name: 'Play “E2E transcode”' }).click()
    await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible()
    await bar.getByRole('button', { name: 'Pause' }).click()
    await expect(queue.getByRole('listitem')).toHaveCount(2)
  }

  try {
    // Off by default: the device asking for "Always" still gets the original file.
    await page.addInitScript(() => {
      if (!localStorage.getItem('krill.transcode'))
        localStorage.setItem('krill.transcode', JSON.stringify({ policy: 'always' }))
    })
    await playList()
    await expect(bar.getByText(/^Original · FLAC/)).toBeVisible()
    await expect(icons).toHaveCount(0)

    // Turn it on in Settings (this device already says Always).
    await page.goto('/settings#transcoding')
    const server = page.getByRole('form', { name: 'Server transcoding' })
    await server.getByLabel('Allow transcoding on this server').check()
    await server.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await expect(page.getByRole('radio', { name: 'Always', exact: true })).toBeChecked()
    expect(await axe(page)).toEqual([])

    await playList()
    await expect(bar.getByText('Transcoded · FLAC → Opus 160 kbps')).toBeVisible()
    await expect(icons).toHaveCount(1)
    await expect(
      queue
        .getByRole('listitem')
        .first()
        .getByRole('img', { name: /^Transcoded · FLAC/ }),
    ).toBeVisible()
    await expect(queue.getByRole('listitem').nth(1).getByTestId('transcode-icon')).toHaveCount(0)

    // The MP3 is at the target already: it plays as the original, labelled so.
    await bar.getByRole('button', { name: 'Next' }).click()
    await expect(bar.getByText(/^Original · MP3 128 kbps/)).toBeVisible()

    // The download dialog offers both, labelled.
    await page.goto('/now-playing')
    await page.getByRole('button', { name: 'Previous' }).first().click()
    await page.getByRole('button', { name: 'More track actions' }).click()
    await page.getByRole('menuitem', { name: 'Download file…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('radio', { name: /^Original · FLAC/ })).toBeChecked()
    await expect(dialog.getByRole('radio', { name: 'Transcoded · FLAC → Opus 160 kbps' })).toBeVisible()
    expect(await axe(page)).toEqual([])
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    // "On mobile data only" on a desktop browser: originals again, no icons.
    await page.goto('/settings#transcoding')
    await page.getByRole('radio', { name: 'On mobile data only' }).check()
    await expect(page.getByText(/Cache: 1 file/)).toBeVisible()
    await page.screenshot({ path: 'test-results/screens/transcode-settings.png' })
    await showQueue()
    await expect(queue.getByRole('listitem')).toHaveCount(2)
    await expect(icons).toHaveCount(0)
  } finally {
    await request.put('/api/transcode/settings', {
      headers: auth,
      data: { enabled: false, format: 'opus', bitrate: 160, cache_limit_mb: 2048 },
    })
    await request.delete(`/api/playlists/${list.id}`, { headers: auth })
  }
})
