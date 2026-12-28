// node website/shots/store.mjs [names]: the Google Play pictures, into out/store. Needs demo-api and demo-web (README.md).
// Phone shots get a caption, as in the store video; tablet and TV shots are the plain screen.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { albumId, api, open, play, run, tab } from './lib.mjs'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test')
const at = (p) => new URL(p, import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), DIR = at('out/store/')
mkdirSync(DIR, { recursive: true })
const font = readFileSync(at('../public/fonts/space-grotesk-latin-wght-normal.woff2')).toString('base64')
const wordmark = /<symbol id="wordmark"[\s\S]*?<\/symbol>/.exec(readFileSync(at('../public/index.html'), 'utf8'))[0]
const mark = readFileSync(at('../../docs/brand/krill-mark.svg'), 'utf8')
const b = await chromium.launch()
/** Draws `body` at w × h. */
const draw = async (name, w, h, bg, body) => {
  const p = await b.newPage({ viewport: { width: w, height: h } })
  await p.setContent(`<style>@font-face{font-family:G;src:url(data:font/woff2;base64,${font});font-weight:300 700}*{margin:0;box-sizing:border-box}body{background:${bg};width:${w}px;height:${h}px;overflow:hidden;position:relative;font:700 100px/1.02 G;letter-spacing:-.045em;color:#0d0d0d}</style><svg width="0" height="0" style="position:absolute">${wordmark}</svg>${body}`)
  await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]))
  await p.screenshot({ path: `${DIR}${name}.png` }); await p.close()
}
const phoneAt = (png, x, y, w) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;border:${Math.round(w / 70)}px solid #0d0d0d;border-radius:${Math.round(w / 12)}px;overflow:hidden;background:#0d0d0d;box-shadow:${Math.round(w / 39)}px ${Math.round(w / 39)}px 0 #0d0d0d;line-height:0"><img style="width:100%" src="data:image/png;base64,${png.toString('base64')}"></div>`
const settle = async (g) => { await g.waitForFunction(() => !document.querySelector('.animate-spin')); await g.waitForTimeout(1500) }
const phone = (n, name, colour, text, f, opt = {}) => [`phone-${n}-${name}`, async () => {
  const g = await open({ phone: true, ...opt }); await f(g); await settle(g); const png = await g.screenshot()
  await draw(`phone-${n}-${name}`, 1080, 1920, colour, `<div style="position:absolute;left:64px;right:64px;top:0;height:340px;font-size:104px;display:flex;align-items:center;justify-content:center;text-align:center;text-wrap:balance"><div>${text}</div></div>${phoneAt(png, 182, 346, 716)}`)
  if (name === 'albums') await draw('feature-graphic', 1024, 500, '#C6FF00', `<svg style="position:absolute;left:56px;top:72px;width:440px;height:156px"><use href="#wordmark"/></svg><div style="position:absolute;left:62px;top:262px;width:560px;font-size:58px;text-wrap:balance">Your music, from your own server</div>${phoneAt(png, 690, 52, 262)}`)
}]
const wide = (kind, n, name, f) => [`${kind}-${n}-${name}`, async () => {
  const g = await open({ width: 1280, height: 720, scale: 1.5, store: name === 'radio' ? { 'krill.panel': { width: 340, collapsed: true } } : {} }); await f(g)
  if (kind === 'tv') { await g.evaluate(async () => (await import('/src/lib/tv.ts')).startTv()); await g.mouse.move(2, 2); await g.keyboard.press('ArrowDown'); await g.keyboard.press('ArrowDown') }
  await settle(g); await g.screenshot({ path: `${DIR}${kind}-${n}-${name}.png` })
}]
const bar = (g) => g.getByRole('region', { name: 'Player' })
const now = (g) => bar(g).getByRole('link', { name: /^Now playing: / }).click()
const words = ['Morning on the window', 'Written with a finger', 'Half a name and rubbed away', 'The street is made of water', 'The bus is made of light', 'Hold still, hold still', 'It clears if you wait', 'Glass weather', 'Nobody’s coming out today']
const lyrics = (g) => g.route('**/api/tracks/*/lyrics', (r) => r.fulfill({ json: { plain: null, source: 'sidecar', synced: words.map((text, i) => ({ time_ms: i * 1700, text })) } }))
const albums = async (g) => { await play(g, 'Voltage Garden', 2); await tab(g, 'Albums'); await g.waitForTimeout(4000) }
const album = async (g) => { await play(g, 'Eleven Small Orbits', 3) }
const playing = async (g) => { await lyrics(g); await play(g, 'Glass Weather', 2, .44); await g.getByRole('contentinfo', { name: 'Player' }).getByRole('link').first().click() }
const radio = async (g) => { await g.go('/radio') }
// The invented genres are not on Krill's own list; the demo should not show that as an issue.
await api('PUT', '/api/me/settings/ui.flag_rules', { value: { rules: ['mixed_years'], fields: [], custom: [] } })
await draw('icon', 512, 512, '#0F0F10', `<div style="position:absolute;inset:0;display:grid;place-items:center;color:#F5F5F0">${mark.replace('<svg ', '<svg style="width:370px;height:370px" ')}</div>`)
await draw('tv-banner', 1280, 720, '#0F0F10', `<div style="position:absolute;inset:0;display:grid;place-items:center;color:#F5F5F0"><svg style="width:920px;height:327px"><use href="#wordmark"/></svg></div>`)
await run(Object.fromEntries([
  phone(1, 'albums', '#C6FF00', 'All your music, from your own server', async (g) => { await play(g, 'Voltage Garden'); await g.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Albums' }).click(); await g.waitForTimeout(4000) }),
  phone(2, 'playing', '#FF2E88', 'Plays your files as they are', async (g) => { await play(g, 'Private Skies'); await now(g) }),
  phone(3, 'lyrics', '#5CC8FF', 'Lyrics that follow the song', async (g) => { await lyrics(g); await play(g, 'Glass Weather'); await now(g); await g.getByRole('button', { name: 'Lyrics' }).click(); await g.waitForTimeout(3000) }),
  phone(4, 'playlist', '#FFE600', 'Playlists, folders and smart lists', async (g) => { const p = await api('GET', '/api/playlists'); await g.go(`/playlists/${(p.items ?? p.playlists ?? p).find((x) => x.name.startsWith('Rain')).id}`) }),
  phone(5, 'eq', '#FF5F1F', 'A ten-band equalizer', async (g) => { await play(g, 'Machine Hymnal'); await now(g); await g.getByRole('button', { name: 'Equalizer' }).click(); await g.getByRole('dialog', { name: 'Equalizer' }).getByLabel('Preset', { exact: true }).selectOption('Bass Boost') }),
  phone(6, 'radio', '#B79CFF', 'Radio works without a server', radio),
  phone(7, 'edit', '#C6FF00', 'Fix tags on your phone, and undo it', async (g) => { await g.go(`/albums/${await albumId('Hard Shoulder')}`); await g.getByRole('button', { name: 'More album actions' }).click(); await g.getByRole('menuitem', { name: 'Edit tags' }).click(); await g.getByRole('menuitem', { name: 'Edit album…' }).click(); await g.getByRole('dialog', { name: 'Edit Album' }).waitFor(); await g.evaluate(() => document.activeElement.blur()) }),
  phone(8, 'colour', '#5CFFC9', 'In the colours you pick', async (g) => { await play(g, 'Night Bus Physics'); await now(g) }, { theme: { mode: 'light', accents: { dark: '#FF2E88', light: '#FF2E88' } } }),
  ...['tablet', 'tv'].flatMap((k) => [wide(k, 1, 'albums', albums), wide(k, 2, 'album', album), wide(k, 3, 'playing', playing), wide(k, 4, 'radio', radio)]),
]))
await b.close()
