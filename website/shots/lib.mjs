import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { login } from './login.mjs'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test')
export const API = 'http://127.0.0.1:4761', WEB = 'http://127.0.0.1:5186'
export const RAW = new URL('out/raw/', import.meta.url)
mkdirSync(RAW, { recursive: true })
export const token = await login(API)
export const api = async (method, path, body) => { const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${await r.text()}`); return r.status === 204 ? null : r.json() }
export const albumId = async (title) => (await api('GET', '/api/albums?limit=100&sort=title')).items.find((a) => a.title === title).id
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
export async function open({ phone = false, store = {}, theme, width, height, scale } = {}) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: width ?? 1440, height: height ?? 900 }, deviceScaleFactor: scale ?? 2 })
  // Made-up addresses for station and mix pictures: served from the drawn covers, never from the network.
  await ctx.route((u) => u.href.includes('covers.example'), (r) => r.fulfill({ contentType: 'image/jpeg', body: readFileSync(new URL(`out/covers/${/(\d\d)\.jpg/.exec(decodeURIComponent(r.request().url()))[1]}.jpg`, import.meta.url)) }))
  await ctx.addInitScript(([url, tok, s]) => { localStorage.setItem('krill.serverUrl', JSON.stringify(url)); localStorage.setItem('krill.token', JSON.stringify(tok)); for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(v)) }, [WEB, token, store])
  if (theme) await ctx.route('**/api/me/settings', async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(); await r.fulfill({ response: res, json: { ...(await res.json()), 'ui.theme': theme } }) })
  // The shots run on plain HTTP on this machine only; over HTTPS, the documented way, there is no such bar.
  await ctx.addInitScript(() => addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '[role=status].bg-warning{display:none!important}'; document.head.append(s) }))
  const page = await ctx.newPage()
  page.setDefaultTimeout(12000)
  page.go = async (p) => { await page.goto(WEB + p); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500) }
  page.snap = async (name, opt = {}) => { await page.waitForFunction(() => !/Loading/.test(document.body.innerText) && [...document.images].every((i) => { const b = i.getBoundingClientRect(); return i.complete || !i.checkVisibility() || !b.width || b.top > innerHeight || b.bottom < 0 || b.left > innerWidth }) && !document.querySelector('.animate-spin')); await page.waitForTimeout(700); await (opt.of ?? page).screenshot({ path: new URL(`${name}.png`, RAW).pathname.replace(/^\/(\w:)/, '$1'), ...(opt.clip ? { clip: opt.clip } : {}) }) }
  return page
}
/** Plays an album from track `n`, from `at` of the way in. */
export async function play(page, title, n = 1, at = .31) {
  await page.go(`/albums/${await albumId(title)}`)
  await page.getByRole('main').getByRole('button', { name: /^Play “/ }).first().click()
  const phone = (await page.viewportSize()).width < 1000
  const bar = phone ? page.getByRole('region', { name: 'Player' }) : page.getByRole('contentinfo', { name: 'Player' })
  await bar.getByRole('button', { name: 'Pause' }).waitFor()
  for (let i = 1; i < n; i++) { await bar.getByRole('button', { name: 'Next' }).click(); await page.waitForTimeout(500) }
  if (!phone) { const seek = bar.getByRole('slider', { name: 'Seek' }); await page.waitForTimeout(700); const b = await seek.boundingBox(); await page.mouse.click(b.x + b.width * at, b.y + b.height / 2); await page.waitForTimeout(900) }
  return bar
}
export const tab = (page, name) => page.getByRole('navigation', { name: 'Library views' }).getByRole('link', { name, exact: true }).click()
/** Runs the named shots, four at a time: more than that and the pages time out. */
export const run = async (shots) => {
  const only = process.argv.slice(2), bad = [], left = Object.entries(shots).filter(([n]) => !only.length || only.includes(n))
  await Promise.all([1, 2, 3, 4].map(async () => { for (let s; (s = left.shift());) try { await s[1]() } catch (e) { bad.push(s[0]); console.log('FAILED', s[0], String(e).slice(0, 300)) } }))
  await browser.close(); console.log('done', bad.length ? `failed: ${bad}` : '')
}
