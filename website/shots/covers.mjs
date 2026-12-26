// node website/shots/covers.mjs <out folder>: one JPEG per album (needs web/node_modules for Playwright and fonts)
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { albums } from './catalogue.mjs'
const web = new URL('../../web/', import.meta.url)
const { chromium } = createRequire(new URL('package.json', web))('@playwright/test')
const out = process.argv[2]
mkdirSync(out, { recursive: true })
const font = (n, f) => `@font-face{font-family:"${n}";font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(new URL(`node_modules/@fontsource-variable/${f}`, web)).toString('base64')})}`
const b = await chromium.launch(), p = await b.newPage()
await p.goto(new URL('covers.html', import.meta.url).href)
await p.addStyleTag({ content: font('Space Grotesk Variable', 'space-grotesk/files/space-grotesk-latin-wght-normal.woff2') + font('Inter Variable', 'inter/files/inter-latin-wght-normal.woff2') })
await p.evaluate(() => Promise.all([...document.fonts].map((f) => f.load())))
for (const a of albums) writeFileSync(`${out}/${String(a.i).padStart(2, '0')}.jpg`, Buffer.from((await p.evaluate((x) => draw(x), a)).split(',')[1], 'base64'))
await p.setViewportSize({ width: 1470, height: 1260 })
await p.setContent(`<body style="margin:0;display:grid;grid-template-columns:repeat(7,1fr)">${albums.map((a) => `<img style="width:100%" src="data:image/jpeg;base64,${readFileSync(`${out}/${String(a.i).padStart(2, '0')}.jpg`).toString('base64')}">`).join('')}`)
await p.screenshot({ path: `${out}/sheet.png` })
await b.close()
