// The pictures in the README, made from the raw shots (capture.mjs) into docs/readme: node website/shots/readme.mjs
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test')
const at = (p) => fileURLToPath(new URL(p, import.meta.url))
mkdirSync(at('../../docs/readme/'), { recursive: true })
mkdirSync(at('out/readme/'), { recursive: true })
// Phone and map pictures come from the website, where they were checked; the rest from the raw shots
const shot = (n) => new URL(/^p-|map/.test(n) ? `../public/img/${n}.webp` : `out/raw/${n}.png`, import.meta.url).href
const cable = /<svg class="cable"[\s\S]*?<\/svg>/.exec(readFileSync(at('../public/index.html'), 'utf8'))[0]
const LIME = '#c6ff00', PINK = '#ff2e88', YELLOW = '#ffe600', BLUE = '#5b9dff', ORANGE = '#ff8a1f', MINT = '#8ff0c4', VIOLET = '#b18cff'

const css = `
@font-face { font-family: Grotesk; src: url(${new URL('../public/fonts/space-grotesk-latin-wght-normal.woff2', import.meta.url).href}); font-weight: 300 700 }
* { box-sizing: border-box; margin: 0 }
body { background: none }
#art { position: relative; overflow: hidden; border: 4px solid #0f0f10; border-radius: 22px; color: #0f0f10 }
h1 { position: absolute; left: 48px; top: 62px; font: 700 92px/.94 Grotesk; letter-spacing: -.035em }
.cable { position: absolute; right: 70px; top: 42px; width: 420px; overflow: visible }
.shot { position: absolute; border: 4px solid #0f0f10; border-radius: 16px; background: #1f2b2d; box-shadow: 12px 12px 0 #0f0f10; display: block }
.phone { border-radius: 38px; border-width: 9px }
.dots { position: absolute; left: 0; right: 0; bottom: 26px; display: flex; justify-content: center; gap: 16px }
.dots i { width: 38px; height: 38px; border: 4px solid #0f0f10; border-radius: 50% }
.dots .on { box-shadow: 0 0 0 5px #fff, 0 0 0 9px #0f0f10 }`
const img = (name, style, cls = '') => `<img class="shot ${cls}" src="${shot(name)}" style="${style}">`
const tile = (colour, inner) => [640, 420, colour, inner]
const accents = [['albums', LIME], ['accent-pink', PINK], ['accent-orange', ORANGE], ['accent-violet', VIOLET], ['accent-blue', BLUE]]

const arts = {
  banner: [1200, 760, LIME, `<h1>The music<br>library you<br>run yourself</h1>${cable}${img('albums', 'left:40px;top:392px;width:1112px;box-shadow:none')}`],
  devices: [1200, 640, YELLOW, img('playing', 'left:44px;top:56px;width:830px') + img('p-albums-780', 'left:674px;top:92px;width:236px', 'phone') + img('p-playlist-780', 'left:926px;top:40px;width:236px', 'phone')],
  'tile-tags': tile(PINK, img('edit-dialog', 'left:92px;top:40px;width:456px')),
  'tile-health': tile(YELLOW, img('health', 'left:36px;top:36px;width:1010px')),
  'tile-playing': tile(BLUE, img('playing', 'left:36px;top:36px;width:860px')),
  'tile-playlist': tile(MINT, img('playlist', 'left:36px;top:36px;width:900px')),
  'tile-radio': tile(ORANGE, img('radio-map-2000', 'left:36px;top:36px;width:980px')),
  'tile-assistant': tile(VIOLET, img('assistant', 'left:96px;top:34px;width:448px')),
  ...Object.fromEntries(accents.map(([name, colour], i) => [`colour-${i}`, [1200, 836, colour,
    img(name, 'left:50px;top:44px;width:1088px;') + `<div class="dots">${accents.map(([, c], j) => `<i class="${i === j ? 'on' : ''}" style="background:${c}"></i>`).join('')}</div>`]])),
}

const browser = await chromium.launch()
const page = await browser.newPage({ deviceScaleFactor: 1.5, viewport: { width: 1200, height: 900 } })
await page.goto(new URL('covers.html', import.meta.url).href) // any page from disk, so that it may load the shots
for (const [name, [w, h, colour, inner]] of Object.entries(arts)) {
  await page.setContent(`<style>${css}</style><div id="art" style="width:${w}px;height:${h}px;background:${colour}">${inner}</div>`)
  await page.evaluate(async () => { await document.fonts.load('700 92px Grotesk'); await Promise.all([...document.images].map((i) => i.decode())) })
  await page.locator('#art').screenshot({ path: at(`out/readme/${name}.png`), omitBackground: true })
}
await browser.close()

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args])
for (const name of Object.keys(arts).filter((n) => !n.startsWith('colour-'))) ffmpeg('-i', at(`out/readme/${name}.png`), '-c:v', 'libwebp', '-quality', '86', at(`../../docs/readme/${name}.webp`))
// One picture that changes colour, and a still one for people who ask for less movement
ffmpeg('-framerate', '1/1.6', '-i', at('out/readme/colour-%25d.png'), '-vf', 'scale=1200:-1', '-c:v', 'libwebp_anim', '-quality', '80', '-loop', '0', at('../../docs/readme/colours.webp'))
ffmpeg('-i', at('out/readme/colour-0.png'), '-vf', 'scale=1200:-1', '-c:v', 'libwebp', '-quality', '80', at('../../docs/readme/colours-still.webp'))
