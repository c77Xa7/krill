// node website/shots/video-clips.mjs [names]: records the phone layout for the store video into out/video/<name>.mp4,
// and the app in four colours as pictures.
// Needs demo-api and demo-web running and seeded (README.md), and ffmpeg.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { api, albumId, open, play, run } from './lib.mjs'
const DIR = new URL('out/video/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'); mkdirSync(DIR, { recursive: true })
const wait = (g, ms) => g.waitForTimeout(ms)
const glide = (g, y, ms) => g.evaluate(([y, ms]) => new Promise((done) => {
  const from = scrollY, t0 = performance.now(), ease = (t) => (t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
  requestAnimationFrame(function f(t) { const p = Math.min(1, Math.max(0, (t - t0) / ms)); scrollTo({ top: from + (y - from) * ease(p), behavior: 'instant' }); p < 1 ? requestAnimationFrame(f) : done() })
}), [y, ms])
/** Records what `act` does. Frames come when the page changes, so each is held until the next. */
const clip = (name, ready, act) => async () => {
  const g = await open({ phone: true }); await ready(g)
  const cdp = await g.context().newCDPSession(g), frames = [], dir = `${DIR}${name}/`; rmSync(dir, { recursive: true, force: true }); mkdirSync(dir)
  cdp.on('Page.screencastFrame', (f) => { frames.push(f.metadata.timestamp); writeFileSync(`${dir}${frames.length}.jpg`, f.data, 'base64'); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}) })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1170, maxHeight: 2532, everyNthFrame: 1 })
  const t0 = Date.now(); await act(g); const s = (Date.now() - t0) / 1000
  await cdp.send('Page.stopScreencast'); await wait(g, 200)
  const end = frames[0] + s
  writeFileSync(`${dir}list.txt`, frames.map((t, i) => `file '${i + 1}.jpg'\nduration ${Math.max(.001, (frames[i + 1] ?? end) - t).toFixed(4)}`).join('\n') + `\nfile '${frames.length}.jpg'\n`)
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', `${dir}list.txt`, '-vf', 'scale=1170:2532,fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', `${DIR}${name}.mp4`])
  rmSync(dir, { recursive: true }); console.log(name, `${s.toFixed(1)} s, ${(frames.length / s).toFixed(0)} frames a second`)
}
const bar = (g) => g.getByRole('region', { name: 'Player' })
const now = (g) => bar(g).getByRole('link', { name: /^Now playing: / })
const nav = (g, name) => g.getByRole('navigation', { name: 'Main' }).getByRole('link', { name })
// The invented genres are not on Krill's own list; the demo should not show that as an issue.
await api('PUT', '/api/me/settings/ui.flag_rules', { value: { rules: ['mixed_years'], fields: [], custom: [] } })
await run({
  albums: clip('albums', async (g) => { await play(g, 'Voltage Garden'); await nav(g, 'Albums').click(); await wait(g, 5000) }, async (g) => { await wait(g, 600); await glide(g, 1100, 2600); await wait(g, 300); await glide(g, 350, 1500); await wait(g, 900) }),
  playing: clip('playing', async (g) => { await g.go(`/albums/${await albumId('Private Skies')}`); await wait(g, 1500) }, async (g) => { await wait(g, 700); await g.getByRole('main').getByRole('button', { name: /^Play “/ }).first().click(); await bar(g).getByRole('button', { name: 'Pause' }).waitFor(); await wait(g, 900); await now(g).click(); await wait(g, 3200) }),
  lyrics: clip('lyrics', async (g) => { await g.route('**/api/tracks/*/lyrics', (r) => r.fulfill({ json: { plain: null, source: 'sidecar', synced: ['Morning on the window', 'Written with a finger', 'Half a name and rubbed away', 'The street is made of water', 'The bus is made of light', 'Hold still, hold still', 'It clears if you wait', 'Glass weather', 'Glass weather', 'Nobody’s coming out today'].map((text, i) => ({ time_ms: 1000 + i * 1700, text })) } })); await play(g, 'Glass Weather'); await now(g).click(); await wait(g, 1200) }, async (g) => { await wait(g, 700); await g.getByRole('button', { name: 'Lyrics' }).click(); await wait(g, 5200) }),
  eq: clip('eq', async (g) => { await play(g, 'Machine Hymnal'); await now(g).click(); await wait(g, 1500) }, async (g) => { await wait(g, 400); await g.getByRole('button', { name: 'Equalizer' }).click(); const p = g.getByRole('dialog', { name: 'Equalizer' }).getByLabel('Preset', { exact: true }); await wait(g, 1100); for (const v of ['Bass Boost', 'Rock', 'Dance']) { await p.selectOption(v); await wait(g, 1000) } await wait(g, 600) }),
  playlist: clip('playlist', async (g) => { await g.go('/playlists'); await wait(g, 1500) }, async (g) => { await wait(g, 900); await g.getByRole('main').getByText('Long Drives North').click(); await wait(g, 1400); await glide(g, 520, 1800); await wait(g, 1100) }),
  radio: clip('radio', async (g) => { await g.go('/radio'); await wait(g, 1500) }, async (g) => { await wait(g, 900); await glide(g, 600, 2300); await wait(g, 1500) }),
  ...Object.fromEntries([['dark', '#C6FF00'], ['light', '#FF2E88'], ['dark', '#0266FC'], ['light', '#FF5F1F']].map(([mode, hex], i) => [`colour${i}`, async () => { const g = await open({ phone: true, theme: { mode, accents: { dark: hex, light: hex } } }); await play(g, 'Night Bus Physics'); await now(g).click(); await wait(g, 1200); await g.screenshot({ path: `${DIR}colour${i}.png` }) }])),
})
