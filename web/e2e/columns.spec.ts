import { axe, expect, openView, test } from './fixtures'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

// Excel-style column headers: sort and filter from a header's menu, in the tracks table (server
// side) and on album pages (in the browser); the album page's More menu; the Labels tab.
test('column filters, album actions menu and labels', async ({ signedIn: page, request, token }) => {
  await page.goto('/tracks')
  const rows = page.getByTestId('tracks-scroll').getByRole('row')
  await expect(rows.nth(1)).toBeVisible()
  await page.getByRole('button', { name: /^Format: sort and filter/ }).click()
  const menu = page.getByRole('dialog', { name: 'Format column' })
  await expect(menu.getByRole('checkbox', { name: 'FLAC' })).toBeChecked()
  expect(await axe(page)).toEqual([])
  await menu.getByRole('checkbox', { name: '(Select all)' }).uncheck()
  await menu.getByRole('checkbox', { name: 'FLAC' }).check()
  await menu.getByRole('button', { name: 'OK' }).click()
  await expect(page.getByRole('button', { name: /^Format: sort and filter \(filtered\)/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Clear column filters (1)' })).toBeVisible()
  await expect(
    rows
      .nth(1)
      .getByRole('cell')
      .filter({ hasText: /^FLAC$/ }),
  ).toBeVisible()
  const formats = await rows
    .locator('td')
    .filter({ hasText: /^(MP3|M4A|OGG|OPUS|FLAC)$/ })
    .allTextContents()
  expect(new Set(formats)).toEqual(new Set(['FLAC']))
  await page.getByRole('button', { name: 'Clear column filters (1)' }).click()

  const auth = { Authorization: `Bearer ${token}` }
  const albums = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
  const album = albums.items.find((a: { track_count: number }) => a.track_count >= 3)
  await page.goto(`/albums/${album.id}`)
  await page.getByRole('button', { name: 'More album actions' }).click()
  await expect(page.getByRole('menuitem')).toHaveText([
    'Add to playlist…',
    'Play similar',
    'Rate…',
    'Search',
    'Edit tags',
    'Edit image',
    'Organise files…',
    'Convert…',
    'Download as ZIP',
    'Delete…',
  ])
  await page.getByRole('menuitem', { name: 'Search', exact: true }).click()
  const google = page.getByRole('menuitem', { name: 'Search Google', exact: true })
  await expect(google).toHaveAttribute(
    'href',
    `https://www.google.com/search?q=${encodeURIComponent(`${album.album_artist} - ${album.title}`)}`,
  )
  for (const name of ['Google Images', 'Bandcamp', 'Discogs', 'RYM', 'Spotify'])
    await expect(page.getByRole('menuitem', { name: `Search ${name}` })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // Sort the tracklist by title, Z to A, from the header menu.
  await page.getByRole('button', { name: /^Title: sort and filter/ }).click()
  await page.getByRole('button', { name: 'Sort Z to A' }).click()
  await expect(page.getByRole('columnheader', { name: /Title/ })).toHaveAttribute('aria-sort', 'descending')

  // Image search, answered here so the test never reaches the real image sources.
  await page.route('**/api/pictures/search', (route) =>
    route.fulfill({
      json: [
        {
          url: 'https://img.test/full.jpg',
          thumb: 'https://img.test/thumb.png',
          title: 'A cover',
          source: 'Deezer',
        },
      ],
    }),
  )
  await page.route('https://img.test/**', (route) => route.fulfill({ contentType: 'image/png', body: PNG }))
  await page.getByRole('button', { name: 'More album actions' }).click()
  await page.getByRole('menuitem', { name: 'Edit image' }).click()
  await page.getByRole('menuitem', { name: 'Image search…' }).click()
  const search = page.getByRole('dialog', { name: 'Image Search' })
  await expect(search.getByRole('button', { name: 'Use this image' })).toBeDisabled()
  await search.getByRole('button', { name: /A cover/ }).click()
  await expect(search.getByRole('button', { name: 'Use this image' })).toBeEnabled()
  expect(await axe(page)).toEqual([])
  await search.getByRole('button', { name: 'Cancel' }).click()

  // Labels: a favourite shows its star, can be the only thing shown, and sorts on top. (The test
  // library has no labels.)
  const label = (name: string) => ({ name, album_count: 1, track_count: 3, has_image: false })
  await page.route('**/api/labels', (r) => r.fulfill({ json: [label('Aria'), label('Zed')] }))
  await page.goto('/labels')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Labels')
  const labels = page.getByRole('list', { name: 'Labels' }).getByRole('listitem')
  await expect(labels).toHaveCount(2)
  await labels.nth(1).getByRole('link').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Add to favourites' }).click()
  await expect(labels.nth(1).getByRole('img', { name: 'Favourite' })).toBeVisible()
  await openView(page, 'Sort')
  await page.getByRole('menuitemradio', { name: 'Favourites first' }).click()
  await expect(labels.first()).toContainText('Zed')
  await page.getByRole('button', { name: /^View options/ }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Favourites only' }).click()
  await expect(labels).toHaveCount(1)
  expect(await axe(page)).toEqual([])
})
