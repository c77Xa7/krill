import { axe, expect, test } from './fixtures'

const SCREENS = [
  ['tracks', '/tracks', 'Tracks'],
  ['now-playing', '/now-playing', 'Now Playing'],
  ['albums', '/albums', 'Albums'],
  ['artists', '/artists', 'Artists'],
  ['folders', '/folders', 'Library'],
  ['playlists', '/playlists', 'Playlists'],
  ['radio', '/radio', 'Radio'],
  ['mixes', '/mixes', 'Mixes'],
  ['new-releases', '/new-releases', 'New Releases'],
  ['history', '/history', 'History'],
  ['play-history', '/play-history', 'Play History'],
  ['health', '/health', 'Health'],
  ['jobs', '/jobs', 'Jobs'],
  ['settings', '/settings', 'Settings'],
  ['styleguide', '/styleguide', 'Style Guide'],
] as const

for (const mode of ['dark', 'light'] as const) {
  for (const [name, path, heading] of SCREENS) {
    test(`${name} has no serious axe violations in ${mode} mode`, async ({ signedIn: page, setMode }) => {
      await setMode(mode)
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toContainText(heading)
      await expect(page.locator('html')).toHaveClass(mode === 'dark' ? /dark/ : /^(?!.*dark)/)
      await page.waitForLoadState('networkidle')
      expect(await axe(page)).toEqual([])
      await page.screenshot({ path: `test-results/screens/${name}-${mode}.png` })
    })
  }
}
