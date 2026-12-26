// node --test website/ios.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { TARGET, home, onRequestGet, onRequestPost } from './functions/api/ios.js'

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))
const DB = { prepare: (sql) => { const q = db.prepare(sql); return { bind: (...v) => ({ run: async () => q.run(...v) }), first: async (col) => q.get()[col] } } }
const env = { DB, VOTE_SECRET: 'test' }
const vote = (ip, origin = 'https://krillfm.cc', e = env) => onRequestPost({ env: e, request: new Request('https://krillfm.cc/api/ios', { method: 'POST', headers: { origin, ...(ip && { 'cf-connecting-ip': ip }) } }) })
const total = async () => (await (await onRequestGet({ env })).json()).wanted

test('one home counts once, and its address is not kept', async () => {
  for (const ip of ['203.0.113.5', '203.0.113.5', '203.0.113.6', '2001:db8:1:2::1', '2001:db8:1:2:aaaa::9', '2001:db8:1:3::1']) assert.equal((await vote(ip)).status, 200)
  assert.equal(await total(), 4)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM ios').all()).includes('203.0'))
})
test('a vote from another site, without an address, or before set-up is refused', async () => {
  const before = await total()
  assert.equal((await vote('203.0.113.9', 'https://evil.example')).status, 403)
  assert.equal((await vote(null)).status, 400)
  assert.equal((await vote('203.0.113.9', undefined, {})).status, 503)
  assert.equal(await total(), before)
})
test('the first half of an IPv6 address', () => {
  assert.equal(home('2001:DB8::1'), '2001:db8:0:0'); assert.equal(home('::1'), '0:0:0:0'); assert.equal(home('2001:db8:0:0:1:2:3:4'), '2001:db8:0:0')
})

test('the count comes with the target the page shows', async () => {
  assert.equal((await (await vote('198.51.100.4')).json()).wanted, await total())
  assert.ok(readFileSync(new URL('public/index.html', import.meta.url), 'utf8').includes(`<b id="ios-target">${TARGET}</b>`))
})
