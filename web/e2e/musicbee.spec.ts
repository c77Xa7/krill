import { axe, expect, openSection, test } from './fixtures'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A small MusicBee-style (iTunes format) library XML for the given track paths. */
function libraryXml(paths: string[]): string {
  const tracks = paths
    .map(
      (p, i) => `<key>${i + 1}</key><dict>
<key>Track ID</key><integer>${i + 1}</integer>
<key>Name</key><string>Track ${i + 1}</string>
<key>Location</key><string>${esc('file://localhost/' + encodeURI(`D:/Music/lib/${p}`))}</string>
<key>Rating</key><integer>${i === 0 ? 80 : 60}</integer>
<key>Play Count</key><integer>${i + 4}</integer>
<key>Date Added</key><date>2016-04-0${i + 1}T10:00:00Z</date>
</dict>`,
    )
    .join('\n')
  const items = paths.map((_, i) => `<dict><key>Track ID</key><integer>${paths.length - i}</integer></dict>`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple Computer//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Major Version</key><integer>1</integer>
<key>Tracks</key><dict>${tracks}</dict>
<key>Playlists</key><array>
<dict><key>Name</key><string>Library</string><key>Master</key><true/><key>Playlist ID</key><integer>1</integer></dict>
<dict><key>Name</key><string>MusicBee Mix</string><key>Playlist ID</key><integer>2</integer>
<key>Playlist Persistent ID</key><string>E2E0001</string><key>Playlist Items</key><array>${items.join('')}</array></dict>
</array></dict></plist>`
}

// M5: the MusicBee import wizard, from upload to playlists, with the value changes as a plan.
test('import a MusicBee library file through the wizard', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const settings = await (await request.get('/api/library/settings', { headers: auth })).json()
  await request.put('/api/library/settings', { headers: auth, data: { ...settings, read_only: false } })
  const q = await (
    await request.post('/api/tracks/query', {
      headers: auth,
      data: { limit: 3, with_total: false, sort: [{ field: 'path', desc: false }] },
    })
  ).json()
  const paths: string[] = q.items.map((t: { path: string }) => t.path)

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  await openSection(page, 'Import from MusicBee')
  await page.getByRole('link', { name: 'Start a MusicBee import' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Import from MusicBee')
  await page.getByLabel('Library file (.xml)').setInputFiles({
    name: 'iTunes Music Library.xml',
    mimeType: 'application/xml',
    buffer: Buffer.from(libraryXml(paths)),
  })
  await page.getByRole('button', { name: 'Upload' }).click()

  await expect(page.getByText('The file lists 3 tracks and 1 playlist.')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByLabel(/^Library folder for D:\\Music\\lib/)).not.toHaveValue('')
  await page.getByRole('button', { name: 'Match tracks' }).click()

  await expect(page.getByText(/3 tracks matched by path/)).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Work out changes' }).click()

  await expect(page.getByText(/3 matched tracks: 3 tracks with values to change/)).toBeVisible({
    timeout: 20_000,
  })
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/musicbee-review.png' })
  await page.getByRole('button', { name: /MusicBee import: ratings/ }).click()
  const review = page.getByRole('dialog', { name: /MusicBee import/ })
  await review.getByRole('button', { name: 'Approve 3 changes' }).click()
  await expect(review).toBeHidden()
  await expect(page.getByText(/3 changes applied/)).toBeVisible({ timeout: 20_000 })

  await page.getByRole('button', { name: 'Import playlists and dates' }).click()
  await expect(page.getByRole('heading', { name: 'Import Finished' })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('3 dates added set. Playlists: 1 created.')).toBeVisible()

  const lists = await (await request.get('/api/playlists', { headers: auth })).json()
  const mix = lists.find((p: { name: string }) => p.name === 'MusicBee Mix')
  expect(mix.track_count).toBe(3)
  const track = await (await request.get(`/api/tracks/${q.items[0].id}`, { headers: auth })).json()
  expect(track.personal.play_count).toBe(4)
})
