// Feature requests from Krill's Settings, on any server and in any app. A Cloudflare Pages Function: it keeps each one in
// the database and emails it on. The address it goes to is a secret, never in this file. Set-up: website/README.md.
import { json, who } from './ios.js'

const PER_HOME = 5, PER_DAY = 100 // in 24 hours: enough for people, too few to flood an inbox
const MAX = 2000
// Krill runs at addresses of its users' own, so any page may send; nothing is read back.
const open = (r) => (r.headers.set('access-control-allow-origin', '*'), r)

export const onRequestOptions = () => open(new Response(null, { status: 204, headers: { 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } }))

export async function onRequestPost(ctx) {
  const { request, env } = ctx
  if (!env.DB || !env.VOTE_SECRET || !env.EMAIL_TOKEN || !env.REQUESTS_TO) return open(json({ error: 'Requests can’t be sent yet.' }, 503))
  if (!request.headers.get('cf-connecting-ip')) return open(json({ error: 'no address' }, 400))
  const raw = await request.text()
  let body
  try { body = raw.length < MAX * 4 ? JSON.parse(raw) : null } catch { body = null }
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (text.length < 10 || text.length > MAX) return open(json({ error: `Write between 10 and ${MAX} characters.` }, 400))
  const app = String(body.app ?? '').replace(/[^\w .()-]/g, '').slice(0, 60)

  const home = await who(ctx)
  const last = "at > datetime('now', '-1 day')"
  const mine = await env.DB.prepare(`SELECT count(*) AS n FROM requests WHERE who = ? AND ${last}`).bind(home).first('n')
  const all = await env.DB.prepare(`SELECT count(*) AS n FROM requests WHERE ${last}`).first('n')
  if (mine >= PER_HOME || all >= PER_DAY) return open(json({ error: 'That’s enough requests for today. Try again tomorrow.' }, 429))
  const id = await env.DB.prepare('INSERT INTO requests (who, text, app) VALUES (?, ?, ?) RETURNING id').bind(home, text, app).first('id')
  // The request is safe in the database, so a mail that fails is not the sender's problem.
  if (await mail(env, id, text, app)) await env.DB.prepare('UPDATE requests SET sent = 1 WHERE id = ?').bind(id).run()
  return open(json({ ok: true }))
}

/** Plain text only: what a stranger wrote is never put into a page or a header. */
async function mail(env, id, text, app) {
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.EMAIL_ACCOUNT}/email/sending/send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.EMAIL_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: env.REQUESTS_TO, from: env.REQUESTS_FROM, subject: `Krill feature request ${id}`, text: `${text}\n\n${app}` }),
    })
    if (!r.ok) console.error('mail', r.status)
    return r.ok
  } catch (e) {
    console.error('mail', e.name)
    return false
  }
}
