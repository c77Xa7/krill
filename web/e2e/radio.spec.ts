import { zip } from '../src/test/zip'
import { axe, expect, openView, searchPage, test } from './fixtures'

// Radio and Mixes: add a station and a mix by hand (no outside network), see them share a genre,
// then rename that genre in Settings.
test('add a station and a mix, filter them, and manage the shared genre list', async ({ signedIn: page }) => {
  await page.goto('/radio')
  await page.getByRole('button', { name: 'Add station' }).click()
  let dialog = page.getByRole('dialog', { name: 'Add a Station' })
  await dialog.getByRole('button', { name: 'Enter a stream address instead' }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('E2E FM')
  await dialog.getByLabel('Stream address').fill('http://stream.example/live')
  await dialog.getByLabel('Genres').fill('Deep house')
  await dialog.getByLabel('Mood').fill('Late night')
  await dialog.getByLabel('On air around the clock').check()
  expect(await axe(page)).toEqual([])
  await dialog.getByRole('button', { name: 'Add station' }).click()
  await expect(dialog).toBeHidden()

  const stations = page.getByRole('list', { name: 'Stations' })
  const card = stations.getByRole('listitem').filter({ hasText: 'E2E FM' })
  await expect(card).toContainText('On air')
  await expect(card.getByRole('list', { name: 'Genres' })).toHaveText('Deep house')
  // Playing, its card is highlighted: the grey text on it stays readable.
  await card.getByRole('button', { name: 'Play E2E FM', exact: true }).click()
  await expect(card).toHaveClass(/ bg-accent/)
  const bar = page.getByRole('contentinfo', { name: 'Player' })
  await expect(bar.getByRole('button', { name: 'Shuffle stations' })).toBeVisible()
  expect(await axe(page)).toEqual([])
  await card.getByRole('button', { name: 'Stop E2E FM' }).click()
  await card.getByRole('button', { name: 'Add E2E FM to favourites' }).click()
  await expect(card.getByRole('button', { name: 'Remove E2E FM from favourites' })).toBeVisible()
  await page.getByRole('button', { name: /^View options/ }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Favourites only' }).click()
  await expect(card).toBeVisible()
  await openView(page, 'Filter')
  await page.getByRole('combobox', { name: 'Field' }).selectOption('genre')
  await page.getByRole('textbox', { name: 'Value' }).fill('techno')
  await expect(card).toBeHidden()
  await page.getByRole('textbox', { name: 'Value' }).fill('deep')
  await page.keyboard.press('Escape')
  await expect(card).toBeVisible()
  await searchPage(page, 'Search stations')
  await page.getByRole('searchbox', { name: 'Search stations' }).fill('nothing like it')
  await expect(page.getByRole('heading', { name: 'Nothing matches' })).toBeVisible()
  expect(await axe(page)).toEqual([])

  await page.getByRole('navigation', { name: 'Library views' }).getByRole('link', { name: 'Mixes' }).click()
  await page.getByRole('button', { name: 'Add mix' }).click()
  dialog = page.getByRole('dialog', { name: 'Add a Mix' })
  await dialog.getByLabel('Address', { exact: true }).fill('https://www.mixcloud.com/dj/e2e-set/')
  await dialog.getByLabel('Title', { exact: true }).fill('E2E Set')
  await dialog.getByLabel('Genres').fill('deep house,')
  await dialog.getByRole('button', { name: 'Add track' }).click()
  await dialog.getByLabel('Track 1 time').fill('1:02:03')
  await dialog.getByLabel('Track 1 artist').fill('Someone')
  await dialog.getByLabel('Track 1 title').fill('Something')
  await dialog.getByRole('button', { name: 'Add mix' }).click()
  await expect(dialog).toBeHidden()

  // Saved mixes are a cover grid like Albums; a cover opens the mix on its own site.
  const mix = page.getByRole('list', { name: 'Mixes' }).getByRole('listitem').filter({ hasText: 'E2E Set' })
  await expect(mix.getByRole('link', { name: /E2E Set/ })).toHaveAttribute(
    'href',
    'https://www.mixcloud.com/dj/e2e-set/',
  )
  await expect(mix).toContainText('Mixcloud')
  await mix.getByRole('link', { name: /E2E Set/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Tracklist…' }).click()
  const tracklist = page.getByRole('dialog', { name: 'Tracklist' })
  await expect(tracklist).toContainText('1:02:03')
  await expect(tracklist).toContainText('Someone – Something')
  await page.keyboard.press('Escape')
  // The mix took the station's spelling of the genre: one shared list.
  await mix.getByRole('link').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Edit mix…' }).click()
  dialog = page.getByRole('dialog', { name: 'Edit Mix' })
  await expect(dialog.getByLabel('Genres')).toHaveValue('Deep house')
  await page.keyboard.press('Escape')
  expect(await axe(page)).toEqual([])

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Library' })
  const row = dialog.getByRole('listitem').filter({ hasText: 'Deep house' })
  await page.getByRole('heading', { name: 'Genres, Moods and Styles' }).click()
  await expect(row).toContainText('1 station, 1 mix')
  await row.getByRole('button', { name: 'Rename Deep house' }).click()
  await dialog.getByLabel('Rename Deep house').fill('Deep House')
  // The rename asks first, with what it changes.
  page.once('dialog', (d) => {
    expect(d.message()).toContain('1 station, 1 mix')
    void d.accept()
  })
  await dialog.getByLabel('Rename Deep house').press('Enter')
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Deep House' })).toBeVisible()
  await dialog.getByRole('radio', { name: 'Moods' }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Late night' })).toContainText('1 station')
  expect(await axe(page)).toEqual([])
  await page.keyboard.press('Escape')

  await page.goto('/radio')
  await expect(page.getByRole('list', { name: 'Stations' }).getByRole('list', { name: 'Genres' })).toHaveText(
    'Deep House',
  )
})

// Decision 215: people move over from the STATIC radio app. Then the map: each pin is its logo.
test('bring in a STATIC backup, and play a station from its logo on the map', async ({ signedIn: page }) => {
  const logo =
    '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><path d="M0 0h9v9H0z" fill="red"/></svg>'
  await page.route('https://img.example/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: logo }))
  await page.route('https://tile.openstreetmap.org/**', (r) => r.abort())
  const at = (name: string, latitudeSource: number, longitudeSource: number, imageSource?: string) => ({
    id: name,
    nameSource: name,
    streamUrl: `http://stream.example/${encodeURIComponent(name)}`,
    latitudeSource,
    longitudeSource,
    imageSource,
  })
  const stations = [
    at('<b>Moved</b> FM', 51.5, -0.1, 'https://img.example/moved.svg'),
    at('No Logo FM', 35.6, 139.7),
  ]
  await page.goto('/settings#import-from-static')
  const section = page.getByRole('dialog')
  await section.getByLabel('Backup file (.zip)').setInputFiles({
    name: 'static-backup.zip',
    mimeType: 'application/zip',
    buffer: zip({ 'stations.json': JSON.stringify({ stations }) }),
  })
  await section.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(section.getByText('2 stations: 2 added, 0 updated, 0 skipped')).toBeVisible()

  await page.goto('/radio')
  await page.getByRole('radio', { name: 'Map' }).click()
  const map = page.getByRole('region', { name: 'Stations on a map' })
  const pin = map.getByRole('button', { name: '<b>Moved</b> FM' })
  await expect(pin.locator('img')).toHaveAttribute('src', 'https://img.example/moved.svg')
  await expect(map.getByRole('button', { name: 'No Logo FM' })).toBeVisible()
  await pin.hover()
  await expect(map.getByRole('tooltip')).toHaveText('<b>Moved</b> FM') // as text, not as HTML
  await pin.click()
  const bar = page.getByRole('contentinfo', { name: 'Player' })
  await expect(bar).toContainText('<b>Moved</b> FM')
  expect(await axe(page)).toEqual([])
  await page.getByRole('radio', { name: 'Cards' }).click()
  for (const s of stations) {
    page.once('dialog', (d) => void d.accept())
    await page.getByRole('button', { name: `More for ${s.nameSource}` }).click()
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await expect(page.getByRole('button', { name: `Play ${s.nameSource}` })).toBeHidden()
  }
})
