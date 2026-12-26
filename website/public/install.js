// The install guide reads complete without this file; it remembers the ticks, which survive the restart in step 1.
const ticks = [...document.querySelectorAll('.tick input')], left = document.querySelector('#left'), KEY = 'krill.install'
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? [] } catch { return [] } }
const show = () => {
  const n = ticks.filter((t) => !t.checked).length
  document.body.classList.toggle('finished', !n)
  left.textContent = n ? `${n} ${n === 1 ? 'step' : 'steps'} still to tick above.` : 'Press an album, then Play.'
}
const saved = load()
ticks.forEach((t) => { t.checked = saved.includes(t.value) })
document.body.classList.add('ticking')
show()
addEventListener('change', (e) => {
  if (!ticks.includes(e.target)) return
  try { localStorage.setItem(KEY, JSON.stringify(ticks.filter((t) => t.checked).map((t) => t.value))) } catch { /* private window: the ticks last until it closes */ }
  show()
})
// On paper every answer is open
const answers = [...document.querySelectorAll('details')]
addEventListener('beforeprint', () => answers.forEach((d) => { d.dataset.was = d.open ? '1' : ''; d.open = true }))
addEventListener('afterprint', () => answers.forEach((d) => { d.open = !!d.dataset.was }))
document.querySelector('#print').addEventListener('click', () => print())
