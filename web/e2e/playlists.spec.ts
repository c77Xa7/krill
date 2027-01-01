import { axe, expect, test } from './fixtures'

// M5: build a playlist from the Tracks context menu and reorder it with the keyboard only.
test('add tracks to a new playlist, then reorder with the keyboard', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/tracks')
  const rows = page.getByRole('row')
  await rows.nth(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add to playlist…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add to Playlist' })
  await dialog.getByPlaceholder('Name').fill('E2E keyboard list')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()

  const lists = await (await request.get('/api/playlists', { headers: auth })).json()
  const list = lists.find((p: { name: string }) => p.name === 'E2E keyboard list')
  expect(list.track_count).toBe(1)
  // Two more tracks through the API, so there is something to reorder.
  const q = await (
    await request.post('/api/tracks/query', { headers: auth, data: { limit: 3, with_total: false } })
  ).json()
  const more = q.items.slice(1, 3).map((t: { id: number }) => t.id)
  await request.post(`/api/playlists/${list.id}/tracks`, { headers: auth, data: { track_ids: more } })
  const order = async () =>
    (await (await request.get(`/api/playlists/${list.id}/tracks`, { headers: auth })).json()).items.map(
      (e: { track: { id: number } }) => e.track.id,
    )
  const before = await order()

  await page.getByRole('link', { name: 'Playlists' }).first().click()
  await page.getByRole('link', { name: /E2E keyboard list/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E keyboard list')
  await page.getByRole('radio', { name: 'Tracks' }).click()
  expect(await axe(page)).toEqual([])

  const handle = page.getByRole('button', { name: /, position 1$/ })
  await handle.focus()
  // Each step waits for dnd-kit's screen reader announcement, as a user waits for the row to move.
  const announced = (text: string) => expect(page.getByText(text, { exact: true })).toBeAttached()
  await page.keyboard.press('Space')
  await announced('Over position 1.')
  await page.keyboard.press('ArrowDown')
  await announced('Over position 2.')
  await page.keyboard.press('ArrowDown')
  await announced('Over position 3.')
  await page.keyboard.press('Space')
  await expect.poll(order).toEqual([before[1], before[2], before[0]])
  await page.screenshot({ path: 'test-results/screens/playlist.png' })
})

// Every item's menu adds its tracks to a playlist, which then shows its albums or its tracks.
test('add an album and an artist to a playlist, and see it as albums and as tracks', async ({
  signedIn: page,
  request,
  token,
}) => {
  const headers = { Authorization: `Bearer ${token}` }
  const add = async (link: import('@playwright/test').Locator) => {
    await link.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Add to playlist…' }).click()
    return page.getByRole('dialog', { name: 'Add to Playlist' })
  }
  const inList = async () => {
    const all = await (await request.get('/api/playlists', { headers })).json()
    const { id } = all.find((p: { name: string }) => p.name === 'E2E mixed')
    return (await (await request.get(`/api/playlists/${id}/tracks`, { headers })).json()).items
  }

  // A new playlist made on the way, from an album.
  await page.goto('/albums')
  let dialog = await add(
    page.getByRole('list', { name: 'Albums' }).getByRole('link').filter({ hasText: 'Signal Path' }).first(),
  )
  await expect(dialog).toContainText('“Signal Path”, 7 tracks')
  await dialog.getByPlaceholder('Name').fill('E2E mixed')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByText('Added 7 tracks to E2E mixed')).toBeVisible()

  // An artist with no album of their own: their tracks on other artists' albums.
  await page.goto('/artists')
  dialog = await add(
    page.getByRole('list', { name: 'Artists' }).getByRole('link').filter({ hasText: 'Alpha Oscillator' }),
  )
  await dialog.getByRole('button', { name: /E2E mixed/ }).click()
  await expect(page.getByText(/Added 3 tracks to E2E mixed/)).toBeVisible()
  expect(await inList()).toHaveLength(10)

  await page.goto('/playlists')
  await page.getByRole('link', { name: /E2E mixed/ }).click()
  const albums = page.getByRole('list', { name: 'Albums' }).getByRole('link')
  await expect(albums.first()).toContainText('Signal Path')
  await expect(albums.nth(1)).toContainText('Various Tones')
  await expect(page.getByRole('radio', { name: 'Albums' })).toBeChecked()
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/playlist-albums.png' })
  await page.getByRole('radio', { name: 'Tracks' }).click()
  await expect(page.getByRole('list', { name: 'E2E mixed tracks' }).getByRole('listitem')).toHaveCount(10)
  await expect(page.getByRole('list', { name: 'E2E mixed tracks' }).locator('img')).toHaveCount(10)
  await page.screenshot({ path: 'test-results/screens/playlist-tracks.png' })
})

// Playlists of albums: covers, moving, removing, copying, folders and the warning for repeats.
test('manage a playlist of albums', async ({ signedIn: page, request, token }) => {
  test.slow() // one long walk through everything a playlist can do
  const headers = { Authorization: `Bearer ${token}` }
  const found = await (await request.post('/api/albums/query', { headers, data: { limit: 200 } })).json()
  type Album = { id: number; title: string; has_art: boolean; track_count: number }
  const albums = (found.items as Album[]).filter((a) => a.has_art).slice(0, 4)
  const track_ids: number[] = []
  for (const a of albums) {
    const d = await (await request.get(`/api/albums/${a.id}`, { headers })).json()
    track_ids.push(...d.tracks.map((t: { id: number }) => t.id))
  }
  const made = await request.post('/api/playlists', { headers, data: { name: 'E2E albums', track_ids } })
  const { id, cover_album_ids } = await made.json()
  expect(cover_album_ids).toEqual(albums.map((a) => a.id))
  const order = async () => {
    const { items } = await (await request.get(`/api/playlists/${id}/tracks`, { headers })).json()
    return [...new Set(items.map((e: { track: { album_id: number } }) => e.track.album_id))]
  }
  try {
    await page.goto('/playlists')
    const tile = page.getByRole('link', { name: /E2E albums/ })
    await expect(tile.locator('img')).toHaveCount(4)
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/playlists.png' })

    // The same menu on its cover as on its page.
    await tile.click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Export M3U…' })).toBeVisible()
    await page.screenshot({ path: 'test-results/screens/playlist-menu.png' })
    await page.getByRole('menuitem', { name: 'Move to folder…' }).click()
    const folder = page.getByRole('dialog', { name: 'Move to Folder' })
    await folder.getByPlaceholder('Name').fill('E2E folder')
    await folder.getByRole('button', { name: 'Create' }).click()
    await expect(folder).toBeHidden()
    await expect(tile).toBeHidden()
    await page.screenshot({ path: 'test-results/screens/playlists-folder.png' })
    await page
      .getByRole('list', { name: 'Folders' })
      .getByRole('link', { name: /E2E folder/ })
      .click()
    await expect(page).toHaveURL(/folder=/)
    await tile.click()

    // Drag the first cover onto the third: it takes that place, and the album does not open.
    const grid = page.getByRole('list', { name: 'Albums' })
    const cover = (title: string) => grid.getByRole('link').filter({ hasText: title }).first()
    await expect(cover(albums[0].title)).toBeVisible()
    await page.waitForTimeout(400)
    const from = await cover(albums[0].title).boundingBox()
    const to = await cover(albums[2].title).boundingBox()
    if (!from || !to) throw new Error('The covers are not on screen')
    await page.mouse.move(from.x + 60, from.y + 60)
    await page.mouse.down()
    await page.mouse.move(from.x + 80, from.y + 70, { steps: 4 })
    await page.mouse.move(to.x + 60, to.y + 60, { steps: 12 })
    await page.screenshot({ path: 'test-results/screens/playlist-drag.png' })
    await page.mouse.up()
    const [a, b, c, d] = albums.map((x) => x.id)
    await expect.poll(order).toEqual([b, c, a, d])
    await expect(page).toHaveURL(new RegExp(`/playlists/${id}$`))

    // The same with arrows.
    await page.getByRole('button', { name: 'More playlist actions' }).click()
    await page.getByRole('menuitem', { name: 'Move and rank albums…' }).click()
    const move = page.getByRole('dialog', { name: 'Move and Rank Albums' })
    await move.getByRole('button', { name: `Move ${albums[0].title} up` }).click()
    await move.getByRole('button', { name: `Move ${albums[0].title} up` }).click()
    await move.getByLabel('Number the albums').check()
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/playlist-move.png' })
    await move.getByRole('button', { name: 'Save' }).click()
    await expect(move).toBeHidden()
    await expect.poll(order).toEqual([a, b, c, d])

    // Ranked: every cover has its number (decision 243).
    for (const [i, x] of albums.entries()) await expect(cover(x.title)).toContainText(`Rank ${i + 1}`)
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/playlist-ranked.png' })

    // On a narrow phone Play and Shuffle share a row, on the screen.
    await page.setViewportSize({ width: 360, height: 800 })
    const [play, shuffle] = await Promise.all(
      [/^Play “/, /^Shuffle “/].map((name) => page.getByRole('button', { name }).boundingBox()),
    )
    expect(shuffle?.y).toBe(play?.y)
    expect((shuffle?.x ?? 999) + (shuffle?.width ?? 0)).toBeLessThanOrEqual(360 - 24)
    await page.setViewportSize({ width: 1440, height: 900 })

    // Its albums as text.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.getByRole('button', { name: 'More playlist actions' }).click()
    await page.getByRole('menuitem', { name: 'Share', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Album list' }).click()
    await expect(page.getByText('Copied 4 albums')).toBeVisible()
    const text = await page.evaluate(() => navigator.clipboard.readText())
    expect(text.split('\n')).toHaveLength(4)
    expect(text.split('\n')[0]).toMatch(/^1\. .* - /)

    // And as a picture (decision 244): to copy, and to save.
    const share = async () => {
      await page.getByRole('button', { name: 'More playlist actions' }).click()
      await page.getByRole('menuitem', { name: 'Share', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Chart image…' }).click()
    }
    await share()
    const chart = page.getByRole('dialog', { name: 'Chart Image' })
    await expect(chart.getByRole('img')).toBeVisible()
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/playlist-chart.png' })
    await chart.getByRole('button', { name: 'Copy' }).click()
    await expect(page.getByText('Copied the picture')).toBeVisible()
    expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toEqual([
      'image/png',
    ])
    const saving = page.waitForEvent('download')
    await chart.getByRole('button', { name: 'Save' }).click()
    const saved = await saving
    expect(saved.suggestedFilename()).toBe('E2E albums.png')
    await saved.saveAs('test-results/screens/chart.png')
    await page.keyboard.press('Escape')

    // An album comes out by its own menu, then goes in again without a warning, then with one.
    await cover(albums[3].title).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Remove from playlist' }).click()
    await expect.poll(order).toEqual([a, b, c])
    for (const twice of [false, true]) {
      await page.goto(`/albums/${d}`)
      await page.getByRole('button', { name: /^More/ }).first().click()
      await page.getByRole('menuitem', { name: 'Add to playlist…' }).click()
      const add = page.getByRole('dialog', { name: 'Add to Playlist' })
      await add.getByRole('button', { name: /E2E albums/ }).hover()
      await page.screenshot({ path: 'test-results/screens/playlist-add.png' })
      await add.getByRole('button', { name: /E2E albums/ }).click()
      if (!twice) await expect.poll(order).toEqual([a, b, c, d])
      else await expect(page.getByRole('dialog', { name: 'Already in This Playlist' })).toBeVisible()
    }
    await page.screenshot({ path: 'test-results/screens/playlist-again.png' })
  } finally {
    await request.delete(`/api/playlists/${id}`, { headers })
    for (const f of await (await request.get('/api/playlist-folders', { headers })).json())
      await request.delete(`/api/playlist-folders/${f.id}`, { headers })
  }
})

test('track rows show their artwork first', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  const rows = page.getByTestId('tracks-scroll').getByRole('row')
  await expect(rows.nth(2).getByRole('cell').first().locator('img')).toBeVisible()
  await page.waitForTimeout(500)
  await page.screenshot({ path: 'test-results/screens/tracks-art.png' })
  await page.goto('/albums')
  await page
    .getByRole('list', { name: 'Albums' })
    .getByRole('link')
    .filter({ hasText: 'Signal Path' })
    .first()
    .click()
  await expect(
    page
      .getByRole('table', { name: 'Tracks' })
      .getByRole('row')
      .nth(1)
      .getByRole('cell')
      .first()
      .locator('img'),
  ).toBeVisible()
  await page.waitForTimeout(600)
  await page.screenshot({ path: 'test-results/screens/album-art.png' })
})
