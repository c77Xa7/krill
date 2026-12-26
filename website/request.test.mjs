// node --test website/request.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { onRequestOptions, onRequestPost } from './functions/api/request.js'
import mailer from './mail/index.js'

const db = new DatabaseSync(':memory:')
db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))
const DB = { prepare: (sql) => { const q = db.prepare(sql), on = (...v) => ({ bind: on, run: async () => q.run(...v), first: async (col) => q.get(...v)?.[col] }); return on() } }
let mails = [], broken = false
const EMAIL = { send: async (m) => { if (broken) throw Object.assign(new Error('no'), { code: 'E_TEST' }); mails.push(m) } }
const MAIL = { fetch: (url, init) => mailer.fetch(new Request(url, init), { EMAIL, REQUESTS_TO: 'owner@example.com' }) }
const env = { DB, VOTE_SECRET: 'test', MAIL }
const send = (body, ip = '203.0.113.5', e = env) => onRequestPost({ env: e, request: new Request('https://krillfm.cc/api/request', { method: 'POST', headers: { origin: 'http://192.168.1.4:4747', 'cf-connecting-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) }) })
const rows = () => db.prepare('SELECT * FROM requests').all()

test('a request is kept, emailed as plain text, and any Krill may send it', async () => {
  const r = await send({ text: '  Please add <b>sleep</b> timers\n', app: 'Krill 1.0 (Android)\r\nBcc: x' })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('access-control-allow-origin'), '*')
  assert.equal(mails.length, 1)
  assert.equal(mails[0].to, 'owner@example.com')
  assert.equal(mails[0].text, 'Please add <b>sleep</b> timers\n\nKrill 1.0 (Android)Bcc x')
  assert.ok(!('html' in mails[0]) && !mails[0].subject.includes('sleep'))
  assert.equal(rows()[0].sent, 1)
  assert.ok(!JSON.stringify(rows()).includes('203.0'))
  assert.equal(onRequestOptions().status, 204)
})
test('a mail that fails is still kept', async () => {
  broken = true
  assert.equal((await send({ text: 'A second good idea' })).status, 200)
  broken = false
  assert.equal(rows().at(-1).sent, 0)
})
test('empty, long and broken ones are refused, and so is everything before set-up', async () => {
  const before = rows().length
  for (const b of [{ text: 'short' }, { text: 'x'.repeat(2001) }, 'not json', 'null', { text: 5 }]) assert.equal((await send(b)).status, 400)
  assert.equal((await send({ text: 'A good enough idea' }, '203.0.113.5', { DB })).status, 503)
  assert.equal(rows().length, before)
})
test('five a day from one home', async () => {
  for (let i = rows().length; i < 5; i++) assert.equal((await send({ text: `Good idea number ${i}` })).status, 200)
  assert.equal((await send({ text: 'One idea too many' })).status, 429)
  assert.equal((await send({ text: 'From somebody else' }, '203.0.113.6')).status, 200)
})
test('the address it goes to is not in the repository', () => {
  for (const f of ['functions/api/request.js', 'mail/index.js', 'mail/wrangler.toml', 'wrangler.toml']) assert.ok(!/@(?!krillfm\.cc)[\w-]+\.\w/.test(readFileSync(new URL(f, import.meta.url), 'utf8')), f)
})
