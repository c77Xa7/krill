// The demo page: joins the line, shows how it is going, and opens the demo in this page when it's your turn (website/demo).
const DEMO = ['localhost', '127.0.0.1'].includes(location.hostname) ? `http://${location.hostname}:4766` : 'https://demo.krillfm.cc'
// A visit that ended sends Krill's own frame here: show this page once, not inside itself.
if (top !== window) top.location.replace(location.href)
const $ = (id) => document.getElementById(id), title = document.title
const kept = { get: () => { try { return sessionStorage.getItem('krill.demo') ?? '' } catch { return '' } }, set: (v) => { try { sessionStorage.setItem('krill.demo', v) } catch { /* a reload then loses the place */ } } }
let ticket = kept.get(), state = '', timer, missed = 0, ends = 0
const minutes = (s) => (s < 60 ? 'less than a minute' : s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} minutes`)

async function ask(path, body) {
  const r = await fetch(`${DEMO}/_demo/${path}`, { method: body === undefined ? 'GET' : 'POST', body, signal: AbortSignal.timeout(8000), cache: 'no-store' })
  if (!r.ok) throw new Error(r.status)
  return r.json()
}
function show(next, heading, text, go, stop) {
  state = next
  $('gate').dataset.state = next
  const [h, p] = $('say').children
  if (h.textContent !== heading) h.textContent = heading // only a change is read out
  if (p.textContent !== text) p.textContent = text
  $('go').hidden = !go; if (go) $('go').textContent = go
  $('stop').hidden = !stop
}
function close() {
  $('visit').hidden = true; $('down').hidden = true
  $('krill').removeAttribute('src')
  document.body.classList.remove('visiting')
  document.title = title; ends = 0
}
function open(left) {
  ends = Date.now() + left * 1000
  if (!$('visit').hidden) return
  document.title = 'Krill demo'
  $('visit').hidden = false
  document.body.classList.add('visiting')
  $('krill').src = `${DEMO}/_demo/enter?t=${encodeURIComponent(ticket)}`
  $('leave').focus()
}
const down = () => (navigator.onLine === false
  ? show('down', 'You’re offline', 'The demo needs an internet connection. This page checks again by itself.')
  : show('down', 'The demo is down right now', 'The computer it runs on is off or restarting. This page checks again by itself, or you can come back later.'))

async function look() {
  clearTimeout(timer)
  let next = 5000
  try {
    const s = ticket ? await ask('line', ticket) : await ask('status')
    missed = 0; $('down').hidden = true
    if (s.state === 'in') { open(s.left); state = 'in' }
    else if (s.state === 'turn') {
      if (document.visibilityState === 'visible') { show('turn', 'It’s your turn', 'Opening Krill…'); open(600); next = 1500 }
      else { document.title = 'Your turn! Krill demo'; show('turn', 'It’s your turn', 'Come in before your place goes to the next visitor.') }
    } else if (s.state === 'waiting') {
      close(); next = s.place > 1 ? 4000 : 1500
      if (s.place === 1 && s.wait === 0) show('waiting', 'Getting the demo ready', 'It’s being put back to how it was. This takes about ten seconds.', '', true)
      else show('waiting', s.place === 1 ? 'You’re next' : `You’re number ${s.place} in the queue`, `Your turn comes in ${minutes(s.wait)} at the latest. Keep this page open: the demo starts here by itself.`, '', true)
    } else if (ticket) { // the place or the visit is gone
      const was = state; ticket = ''; kept.set(''); close()
      if (was === 'in') show('over', 'Your visit is over', 'Thanks for trying Krill. The demo is being put back to how it was.', 'Go again')
      else if (was) show('over', 'Your place has gone', 'This page was quiet for too long, so your turn went to the next visitor.', 'Join again')
      else return look()
      next = 20000
    } else if (state !== 'over') {
      if (s.busy) show('busy', 'Someone is trying it now', s.waiting ? `${s.waiting} in the queue. Join, and the demo opens here when it’s your turn.` : 'Join the queue, and the demo opens here when it’s your turn.', 'Join the queue')
      else show('free', 'The demo is ready', 'No account, nothing to install. You have ten minutes.', 'Start the demo')
    }
  } catch {
    missed++
    if ($('visit').hidden) down()
    else if (missed > 1) $('down').hidden = false
    if (missed > 12 && !$('visit').hidden) { close(); ticket = ''; kept.set(''); down() }
  }
  timer = setTimeout(look, next)
}
$('go').addEventListener('click', async () => {
  $('go').disabled = true
  try {
    const s = await ask('line', '')
    if (s.state === 'full') show('full', 'The queue is full', 'Too many people are waiting. Please try again in a while.', 'Try again')
    else { ticket = s.ticket; kept.set(ticket); state = 'waiting'; await look() }
  } catch { down() }
  $('go').disabled = false
})
const goodbye = () => ticket && navigator.sendBeacon(`${DEMO}/_demo/leave`, ticket)
function leave() {
  goodbye(); ticket = ''; kept.set(''); close()
  show('over', 'Thanks for trying Krill', 'The demo is being put back to how it was. Your own Krill keeps what you do.', 'Go again')
  $('go').focus()
}
$('leave').addEventListener('click', leave)
$('stop').addEventListener('click', leave)
addEventListener('pagehide', goodbye) // a reload comes straight back, and keeps the visit
addEventListener('pageshow', (e) => { if (e.persisted) look() })
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') look() })
setInterval(() => {
  if (!ends) return
  const s = Math.max(0, Math.round((ends - Date.now()) / 1000))
  $('left').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`
}, 1000)
look()
