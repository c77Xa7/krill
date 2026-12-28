// node website/shots/check.mjs: looks at the site at three widths, tries its controls, and runs axe.
// Needs `python -m http.server 5190 --directory website/public`. Shots go to out/site.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
const req = createRequire(new URL('../../web/package.json', import.meta.url))
const { chromium } = req('@playwright/test'), { AxeBuilder } = req('@axe-core/playwright')
const OUT = new URL('out/site/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'); mkdirSync(OUT, { recursive: true })
const b = await chromium.launch()
await Promise.all([[1440, 900], [820, 1100], [390, 844]].map(async ([width, height]) => {
  const ctx = await b.newContext({ viewport: { width, height }, reducedMotion: width === 820 ? 'reduce' : 'no-preference' }), p = await ctx.newPage(), errors = []
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text())); p.on('pageerror', (e) => errors.push(String(e))); p.on('requestfailed', (r) => errors.push(r.url()))
  p.on('request', (r) => assert.equal(new URL(r.url()).host, '127.0.0.1:5190', 'the page asks no other site for anything'))
  // The counter, pretended: down at first, then with 41 requests before this one
  let up = false, wanted = 41
  await ctx.route('**/api/ios', (r) => { if (up && r.request().method() === 'POST') wanted++; return r.fulfill(up ? { json: { ok: true, wanted, target: 350 } } : { status: 503, json: {} }) })
  await p.goto('http://127.0.0.1:5190/'); await p.waitForTimeout(3000); await p.screenshot({ path: `${OUT}${width}-00.png` })
  const total = await p.evaluate(() => document.documentElement.scrollHeight)
  for (let y = height * .8, i = 1; y < total - height + height * .8; y += height * .8, i++) { await p.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y); await p.waitForTimeout(450); await p.screenshot({ path: `${OUT}${width}-${String(i).padStart(2, '0')}.png` }) }
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll at ${width}`)
  await p.click('#try-btn'); await p.waitForTimeout(1100)
  assert.equal(await p.textContent('#try-status'), '7 changes applied'); assert.equal(await p.locator('.val.good').count(), 7)
  await p.locator('#try').screenshot({ path: `${OUT}${width}-try.png` })
  await p.click('#try-btn'); await p.waitForTimeout(1100); assert.equal(await p.locator('.val.bad').count(), 7)
  await p.click('.presets button:has-text("Dance")'); await p.waitForTimeout(700); assert.equal(await p.inputValue('.band input'), '6')
  for (const name of ['Ultra Violet', 'Hot Pink', 'Electric Blue']) { await p.getByRole('radio', { name }).check({ force: true }); await p.waitForTimeout(name === 'Electric Blue' ? 1600 : 60) }
  assert.equal(await p.locator('#stack img').count(), 1); assert.match(await p.locator('#stack img').getAttribute('src'), /blue/)
  await p.screenshot({ path: `${OUT}${width}-blue.png` })
  // The iPhone button: says so when a vote fails, counts once when it works, and remembers
  assert.match(await p.textContent('#ios-note'), /can’t be read/)
  await p.click('#ios'); await p.waitForFunction(() => /isn’t counted/.test(document.querySelector('#ios-status').textContent)); up = true
  await p.click('#ios'); await p.waitForFunction(() => document.querySelector('#ios').disabled && /Thank you/.test(document.querySelector('#ios-status').textContent))
  assert.equal(await p.textContent('#ios-count'), '42'); assert.equal(await p.textContent('#ios-note'), '308 to go.')
  await p.locator('#why').screenshot({ path: `${OUT}${width}-why.png` }); await p.locator('#get').screenshot({ path: `${OUT}${width}-get.png` })
  await p.reload(); assert.ok(await p.isDisabled('#ios')); await p.waitForFunction(() => document.querySelector('#ios-count').textContent === '42')
  for (const a of await p.locator('a:not([aria-disabled])').all()) assert.ok(await a.getAttribute('href'), 'every link goes somewhere')
  const axe = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  // The install guide: ticks survive a restart, and the last one switches the app on
  const g = await ctx.newPage(); g.on('pageerror', (e) => errors.push(String(e)))
  await g.goto('http://127.0.0.1:5190/install.html'); await g.waitForTimeout(500); await g.screenshot({ path: `${OUT}${width}-install-top.png` })
  await g.locator('.tick input').first().check(); await g.reload(); assert.ok(await g.locator('.tick input').first().isChecked())
  assert.equal(await g.textContent('#left'), '4 steps still to tick above.')
  await g.locator('summary').first().click(); await g.evaluate(async () => { for (const i of document.images) { i.loading = 'eager'; await i.decode().catch(() => {}) } })
  await g.screenshot({ path: `${OUT}${width}-install.png`, fullPage: true })
  assert.ok(await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll in the guide at ${width}`)
  const axe2 = await new AxeBuilder({ page: g }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  for (const t of (await g.locator('.tick input').all()).slice(1)) await t.check()
  assert.ok(await g.evaluate(() => document.body.classList.contains('finished')))
  // The privacy policy, which the apps link to
  await g.goto('http://127.0.0.1:5190/privacy.html'); await g.waitForTimeout(500); await g.screenshot({ path: `${OUT}${width}-privacy.png`, fullPage: true })
  assert.ok(await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll in the policy at ${width}`)
  const axe3 = await new AxeBuilder({ page: g }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  // The demo page, against a pretended gate: down, free, in the queue, inside, gone quiet, and out again
  const d = await ctx.newPage(), said = () => d.textContent('#say h2'), says = (t) => d.waitForFunction((x) => document.querySelector('#say h2').textContent === x, t, { timeout: 15000 }), axes = []
  let gate = null
  d.on('pageerror', (e) => errors.push(String(e)))
  await ctx.route('http://127.0.0.1:4766/**', (r) => (!gate ? r.abort() : /enter/.test(r.request().url()) ? r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Krill</title><p>Krill' }) : r.fulfill({ json: gate, headers: { 'access-control-allow-origin': '*' } })))
  const look = async (name) => { await d.screenshot({ path: `${OUT}${width}-demo-${name}.png` }); assert.ok(await d.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll in the demo page at ${width}`); axes.push(...(await new AxeBuilder({ page: d }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations) }
  await d.goto('http://127.0.0.1:5190/demo.html'); await says('The demo is down right now'); await look('down')
  gate = { state: 'out', busy: true, waiting: 1 }; await says('Someone is trying it now')
  gate = { state: 'out', busy: false, waiting: 0 }; await says('The demo is ready'); await look('free')
  gate = { ticket: 't', state: 'waiting', place: 2, wait: 700 }; await d.click('#go'); await says('You’re number 2 in the queue'); await look('queue')
  gate = { state: 'in', left: 600 }; await d.waitForSelector('#visit:not([hidden])'); await d.waitForFunction(() => /left/.test(document.querySelector('#left').textContent)); await look('in')
  gate = null; await d.waitForSelector('#down:not([hidden])', { timeout: 20000 }); await look('lost')
  gate = { state: 'out', busy: false, waiting: 0 }; await says('Your visit is over'); assert.ok(await d.isHidden('#visit'))
  gate = { ticket: 'u', state: 'in', left: 600 }; await d.click('#go'); await d.click('#leave'); assert.equal(await said(), 'Thanks for trying Krill')
  const bad = [...axe.violations, ...axe2.violations, ...axe3.violations, ...axes].map((v) => `${v.id}: ${v.nodes.map((n) => n.target + ' ' + (n.any[0]?.message ?? '')).slice(0, 4).join(' | ')}`)
  assert.deepEqual(errors.filter((e) => !/503|4766|ERR_FAILED/.test(e)), [], `errors at ${width}`); assert.deepEqual(bad, [], `axe at ${width}`)
  console.log(width, 'ok', total)
}))
// The opening, frame by frame, and the picture shown when the address is shared
const p = await b.newPage({ viewport: { width: 1200, height: 630 } })
await p.goto('http://127.0.0.1:5190/')
const at = (t) => p.evaluate((ms) => document.getAnimations().filter((a) => a.timeline === document.timeline).forEach((a) => { a.pause(); a.currentTime = ms }), t)
for (const [i, t] of [0, 400, 700, 1000, 1350, 1500, 1650, 1900, 2400].entries()) { await at(t); await p.screenshot({ path: `${OUT}open-${i}.png` }) }
 await p.addStyleTag({ content: '.top{display:none}' })
await p.screenshot({ path: new URL('../public/img/share.jpg', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), type: 'jpeg', quality: 88 })
await b.close()
