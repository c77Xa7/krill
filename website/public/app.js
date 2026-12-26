// Krill's website. The page reads complete without this file; it adds the cover rows and the three things to try.
const $ = (s, el = document) => el.querySelector(s)
const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el }
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const OUT = 'cubic-bezier(.16, 1, .3, 1)'

// Covers
const cover = (i) => make('img', { src: `img/c${String(i).padStart(2, '0')}.webp`, width: 360, height: 360, alt: '', loading: 'lazy' })
const order = [8, 4, 17, 22, 33, 12, 15, 26, 38, 6, 3, 24, 10, 19, 36, 1, 21, 40, 5, 30, 23, 34, 16, 28]
order.forEach((n, i) => $(i % 2 ? '#row2' : '#row1').append(cover(n)))

// Tags: put an untidy album right, and take it back
const rows = [
  [['Hard Shoulder'], ['Drum & Bass'], ['2023']],
  [['cats eyes', 'Cat’s Eyes'], ['Drum & Bass'], ['2023']],
  [['Sodium Light'], ['drum n bass', 'Drum & Bass'], ['2032', '2023']],
  [['SLIP ROAD', 'Slip Road'], ['DnB', 'Drum & Bass'], ['2023']],
  [['Contraflow [320]', 'Contraflow'], ['drum & bass', 'Drum & Bass'], ['2023']],
]
const wrong = []
$('#try tbody').append(...rows.map((row) => make('tr', {}, ...row.map(([was, now]) => {
  const val = make('span', { className: now ? 'val bad' : 'val', textContent: was })
  if (now) wrong.push({ val, was, now })
  return make('td', {}, val)
}))))
const status = $('#try-status'), btn = $('#try-btn')
let fixed = false
btn.addEventListener('click', () => {
  fixed = !fixed
  wrong.forEach(({ val, was, now }, i) => {
    const swap = () => { val.textContent = fixed ? now : was; val.className = `val ${fixed ? 'good' : 'bad'}` }
    if (calm.matches) return swap()
    val.getAnimations().forEach((a) => a.cancel())
    const half = { duration: 130, delay: i * 55, fill: 'both', easing: 'ease-in' }
    val.animate({ transform: ['none', 'scaleY(0)'] }, half).finished.then(() => { swap(); val.animate({ transform: ['scaleY(0)', 'none'] }, { duration: 260, easing: OUT, fill: 'both' }) }, () => {})
  })
  btn.textContent = fixed ? 'Undo' : 'Apply changes'
  status.textContent = fixed ? `${wrong.length} changes applied` : `${wrong.length} values to put right`
})

// Equalizer: the app's own bands and presets
const PRESETS = { Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'Bass Boost': [7, 6, 5, 3, 1, 0, 0, 0, 0, 0], Vocal: [-2, -3, -2, 1, 3, 4, 3, 1, 0, -1], Rock: [5, 4, 3, 1, -1, -1, 1, 3, 4, 5], Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3], Dance: [6, 5, 2, 0, 0, -2, -3, -3, 0, 0] }
const bands = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'].map((hz) => {
  const input = make('input', { type: 'range', min: -12, max: 12, step: .1, value: 0, ariaLabel: `${hz.replace('k', ' k')}${hz.endsWith('k') ? 'Hz' : ' Hz'}` })
  $('.bands').append(make('div', { className: 'band' }, input, make('span', { textContent: hz })))
  return input
})
function draw() {
  bands.forEach((b) => { const v = ((+b.value + 12) / 24) * 100; b.style.setProperty('--lo', `${Math.min(50, v)}%`); b.style.setProperty('--hi', `${Math.max(50, v)}%`); b.setAttribute('aria-valuetext', `${Math.round(b.value)} dB`) })
}
let run = 0
function preset(name) {
  const from = bands.map((b) => +b.value), to = PRESETS[name], id = ++run, t0 = performance.now(), ms = calm.matches ? 1 : 520
  const step = (t) => { if (id !== run) return; const k = Math.min(1, Math.max(0, (t - t0) / ms)), e = 1 - (1 - k) ** 4; bands.forEach((b, i) => { b.value = from[i] + (to[i] - from[i]) * e }); draw(); if (k < 1) requestAnimationFrame(step) }
  requestAnimationFrame(step); mark(name)
}
const mark = (name) => [...$('.presets').children].forEach((b) => b.setAttribute('aria-pressed', b.textContent === name))
$('.presets').append(...Object.keys(PRESETS).map((name) => make('button', { type: 'button', textContent: name, onclick: () => preset(name) })))
$('.bands').addEventListener('input', () => { run++; mark(''); draw() })
bands.forEach((b, i) => { b.value = PRESETS.Rock[i] }); draw(); mark('Rock')

// Colour: the picked accent wipes across the shot and recolours the page
const ACCENTS = [['Acid Lime', '#c6ff00', '#0f0f10', 'albums'], ['Hot Pink', '#ff2e88', '#0f0f10', 'accent-pink'], ['Electric Blue', '#0266fc', '#ffffff', 'accent-blue'], ['Signal Orange', '#ff5f1f', '#0f0f10', 'accent-orange'], ['Ultra Violet', '#7b2cff', '#ffffff', 'accent-violet']]
const stack = $('#stack')
let latest
async function accent([name, bg, fg, shot]) {
  const old = stack.lastElementChild, next = old.cloneNode()
  Object.assign(next, { srcset: `img/${shot}-1000.webp 1000w, img/${shot}-2000.webp 2000w`, src: `img/${shot}-2000.webp`, loading: 'eager', alt: `The album grid in ${name}.` })
  latest = next
  await next.decode().catch(() => {})
  if (latest !== next) return // another colour was picked while this one loaded
  document.documentElement.style.setProperty('--a', bg); document.documentElement.style.setProperty('--a-fg', fg)
  $('meta[name=theme-color]').content = bg
  stack.append(next)
  if (!calm.matches) await next.animate({ clipPath: ['inset(0 100% 0 0)', 'inset(0)'] }, { duration: 700, easing: OUT }).finished
  while (stack.firstElementChild !== next && stack.contains(next)) stack.firstElementChild.remove()
}
$('.swatches').append(...ACCENTS.map((a, i) => { const input = make('input', { type: 'radio', name: 'accent', checked: !i, onchange: () => accent(a) }), dot = make('i'); dot.style.setProperty('--c', a[1]); return make('label', {}, input, dot, a[0]) }))

// iPhone: one press is one vote, counted by functions/api/ios.js
const ios = $('#ios'), said = $('#ios-status')
const post = async (path) => { const r = await fetch(path, { method: 'POST' }), j = await r.json(); if (!r.ok || !j.ok) throw new Error(r.status); return j }
const saved = { get: () => { try { return localStorage.getItem('krill.ios') } catch { return null } }, set: () => { try { localStorage.setItem('krill.ios', 'voted') } catch { /* private window: the server still counts once */ } } }
function count({ wanted, target }) {
  if (!Number.isInteger(wanted)) throw new Error('no count')
  $('#ios-count').textContent = wanted; $('#ios-target').textContent = target
  Object.assign($('#ios-bar'), { max: target, value: Math.min(wanted, target) })
  $('#ios-note').textContent = wanted >= target ? 'Target reached. Thank you.' : `${target - wanted} to go.`
}
const thank = () => { ios.disabled = true; ios.textContent = 'You’re counted'; said.textContent = 'Thank you.' }
if (saved.get()) thank()
fetch('api/ios').then((r) => r.json()).then(count).catch(() => { $('#ios-note').textContent = 'The count can’t be read right now.' })
ios.addEventListener('click', async () => {
  ios.disabled = true
  try {
    const now = await post('api/ios'); saved.set(); thank(); count(now)
    if (!calm.matches) $('#ios-count').animate({ scale: [1, 1.18, 1] }, { duration: 420, easing: OUT })
  } catch { ios.disabled = false; said.textContent = 'That didn’t get through, so it isn’t counted. Please try again later.' }
})

// The section being read is marked in the header
const links = new Map([...document.querySelectorAll('.top nav a')].map((a) => [a.hash.slice(1), a]))
const seen = new IntersectionObserver((es) => es.forEach((e) => { const a = links.get(e.target.id); if (a) { a.classList.toggle('on', e.isIntersecting); e.isIntersecting ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current') } }), { rootMargin: '-45% 0px -54% 0px' })
links.forEach((_, id) => seen.observe(document.getElementById(id)))
