// The "I want it on iPhone" button. A Cloudflare Pages Function: POST counts one home, GET answers with the total.
// Kept per vote: a scrambled network address, so that one home counts once, and the time. Set-up: website/README.md.
export const TARGET = 350 // also written in public/index.html, for when the count cannot be read
export const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** An IPv6 home has a whole /64 of addresses, so only the first half is looked at. */
export function home(ip) {
  if (!ip.includes(':')) return ip
  const [head, tail = ''] = ip.toLowerCase().split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : []
  const all = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
  return all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')
}

/** Why a request is turned away, or null. */
function refuse({ request, env }) {
  if (!env.DB || !env.VOTE_SECRET) return json({ error: 'not set up' }, 503)
  if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'wrong site' }, 403)
  return request.headers.get('cf-connecting-ip') ? null : json({ error: 'no address' }, 400)
}

export async function who({ request, env }) {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', text.encode(env.VOTE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(home(request.headers.get('cf-connecting-ip')))))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const tally = async (env) => ({ wanted: await env.DB.prepare('SELECT count(*) AS n FROM ios').first('n'), target: TARGET })

export async function onRequestPost(ctx) {
  const no = refuse(ctx)
  if (no) return no
  await ctx.env.DB.prepare('INSERT OR IGNORE INTO ios (who) VALUES (?)').bind(await who(ctx)).run()
  return json({ ok: true, ...(await tally(ctx.env)) })
}

export const onRequestGet = async ({ env }) => (env.DB ? json(await tally(env)) : json({ error: 'not set up' }, 503))
