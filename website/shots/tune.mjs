// The music for the store video: slow-burning industrial dub techno at 120 beats a minute, worked out sample by sample,
// so it is Krill's own: driven kick with a rumble behind it, struck metal, a grinding machine, one clipped minor chord.
const R = 44100, TAU = 2 * Math.PI, BEAT = .5, STEP = BEAT / 4, BAR = 2, SWING = .021
const hz = (m) => 440 * 2 ** ((m - 69) / 12)
let seed = 7; const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1
const lowpass = (f) => { const a = 1 - Math.exp(-TAU * f / R); let y = 0; return (x) => (y += a * (x - y)) }
const highpass = (f) => { const l = lowpass(f); return (x) => x - l(x) }
const bandpass = (damp) => { let lo = 0, band = 0; return (x, f) => { const g = 2 * Math.sin(Math.PI * f / R); lo += g * band; band += g * (x - lo - damp * band); return band } }

/** `seconds` of stereo 16-bit sound. The beat stops at `end`, and the echoes ring on. */
export function tune(seconds, end) {
  const N = Math.round(R * seconds), bus = () => [new Float64Array(N), new Float64Array(N)]
  const drums = bus(), hats = bus(), low = bus(), chord = bus(), metal = bus(), wet = bus(), out = bus(), duck = new Float64Array(N).fill(1)
  const add = ([l, r], t, len, f, pan = 0) => { const s = Math.round(t * R); for (let i = 0; i < len * R && s + i < N; i++) { const v = f(i / R); l[s + i] += v * (1 - pan); r[s + i] += v * (1 + pan) } }
  const bars = Math.round(end / BAR), swell = (t) => .5 - .5 * Math.cos(TAU * Math.min(t, end) / end), step = (s) => s * STEP + (s % 2 ? SWING : 0)
  const wow = (t) => 1 + .0035 * Math.sin(TAU * .55 * t) + .0012 * Math.sin(TAU * 3.1 * t) // a worn tape machine

  const kick = (t, g = 1) => {
    const click = lowpass(3200)
    add(drums, t, .46, (x) => g * (Math.min(1, x / .0015) * Math.exp(-6.5 * x) * Math.sin(TAU * (44 * x + 5.2 * (1 - Math.exp(-30 * x)))) + .5 * Math.exp(-90 * x) * click(noise())))
  }
  // The rumble: what a kick leaves behind in a concrete room.
  const rumble = (t, g) => { const l = lowpass(150); add(low, t, .15, (x) => g * Math.sin(Math.PI * Math.min(1, x / .15)) * (.42 * Math.sin(TAU * 43.65 * x) + 1.5 * l(noise()))) }
  // Struck metal: partials that fit no scale, the high ones dying first.
  const clang = (t, f, g, len, pan, send) => {
    const parts = [1, 1.47, 2.09, 2.76, 3.91, 5.4, 7.13].map((m, i) => ({ f: f * m * (1 + .012 * noise()), a: 1 / (1 + i * .45), d: (3.2 + i * 2.1) / len }))
    const hit = (x) => { let v = .8 * Math.exp(-140 * x) * noise(); for (const p of parts) v += p.a * Math.exp(-p.d * x) * Math.sin(TAU * p.f * x); return g * Math.min(1, x / .001) * Math.tanh(1.5 * v) }
    add(metal, t, len * 1.6, hit, pan); add(wet, t, len * 1.6, (x) => send * hit(x), -pan)
  }
  const slab = (t, g) => { const b = bandpass(.7), l = lowpass(5200), f = (x) => g * Math.min(1, x / .002) * (x < .11 ? 1 : Math.exp(-45 * (x - .11))) * Math.exp(-9 * x) * Math.tanh(3 * l(b(noise(), 760 + 900 * Math.exp(-40 * x)))); add(drums, t, .24, f); add(wet, t, .24, (x) => .22 * f(x)) }
  // One chord, always the same one, muffled and cut short.
  const stab = (t, gain, len = .17) => {
    const osc = [41, 48, 51, 56].flatMap((m) => [-.13, .1].map((d) => ({ f: hz(m + d), p: Math.abs(noise()) })))
    let lo = 0, band = 0; const peak = 500 + 1500 * swell(t)
    add(chord, t, len + .06, (x) => {
      let v = 0; for (const o of osc) { o.p = (o.p + o.f * wow(t + x) / R) % 1; v += 2 * o.p - 1 }
      const f = 2 * Math.sin(Math.PI * (260 + peak * Math.exp(-x * 14)) / R)
      lo += f * band; band += f * (Math.tanh(v * .5) - lo - .45 * band)
      return gain * .62 * Math.tanh(1.6 * lo) * Math.min(1, x / .003) * Math.min(1, Math.max(0, (len + .06 - x) / .06))
    })
  }

  for (let b = 0; b < bars; b++) {
    const t = b * BAR, gap = b === bars - 3
    for (const [s, g] of b % 4 === 3 ? [[3, 1], [6, .55], [13, .8]] : [[3, 1], [10, .6]]) stab(t + step(s), g)
    for (let q = 0; q < 4; q++) {
      const k = t + q * BEAT
      if (gap && q > 1) continue // the beat drops out for a moment before the last scene
      kick(k, b > 1 ? 1 : .7)
      if (b % 4 === 3 && q === 3) kick(k + step(3), .5)
      if (b > 0) for (const [s, g] of [[1, .6], [2, 1], [3, .75]]) rumble(k + s * STEP - .02, g)
      for (let i = 0, s = Math.round(k * R); i < .36 * R && s + i < N; i++) duck[s + i] = Math.min(duck[s + i], .1 + .9 * Math.min(1, i / R / .33) ** 1.7)
    }
    // Two pieces of pipe answering each other across the room.
    for (const [s, f, g, len, pan] of b % 2 ? [[5, 311, .5, .16, .5], [12, 187, .8, .5, -.45], [15, 311, .35, .1, .5]] : [[7, 311, .55, .16, .5], [14, 233, .5, .25, -.3]]) if (!gap || s < 8) clang(t + step(s), f, g * (b ? 1 : .6), len, pan, .2)
    if (b > 1 && !gap) {
      for (let q = 0; q < 4; q++) { const h = highpass(4200), l = lowpass(8200); add(hats, t + q * BEAT + BEAT / 2, .12, (x) => .8 * Math.min(1, x / .002) * Math.exp(-30 * x) * l(h(noise())), .1) }
      for (let s = 0; s < 16; s++) { const h = highpass(6500); if (s % 4) add(hats, t + step(s), .04, (x) => .4 * [0, .8, .35, 1][s % 4] * Math.exp(-105 * x) * h(noise()), s % 2 ? .4 : -.35) }
    }
    if (b > 3 && !gap) { slab(t + BEAT + .012, .5); slab(t + 3 * BEAT + .012, .62); if (b % 2) slab(t + step(15), .22) }
  }
  clang((bars - 3) * BAR + BAR / 2, 92, .5, 1.1, 0, .16) // the door that shuts when the beat drops out
  stab(end, .9, .3); kick(end); clang(end, 92, .32, 1.2, 0, .12)

  // The dub part: a dotted-eighth tape echo that crosses sides and rots at each repeat, then a long dark room.
  const d = Math.round(3 * STEP * R), el = new Float64Array(d), er = new Float64Array(d + 260)
  const [la, lb, ha, hb] = [lowpass(1900), lowpass(1600), highpass(240), highpass(240)]
  const room = [1557, 1867, 2137, 2473, 2791, 3181, 3571, 3989].map((n) => ({ b: new Float64Array(n), i: 0, l: lowpass(2100) }))
  const mud = [highpass(170), highpass(170)], cut = [lowpass(11000), lowpass(11000)], grind = [bandpass(.16), bandpass(.16)], drone = [0, 0, 0], dl = [lowpass(420), lowpass(420)]
  for (let i = 0; i < N; i++) {
    const t = i / R, D = duck[i], on = Math.min(1, t / 1.5) * (t > end ? Math.exp(-3 * (t - end)) : 1), a = i % d, c = i % (d + 260), pl = el[a], pr = er[c]
    const cl = chord[0][i] + .3 * metal[0][i], cr = chord[1][i] + .3 * metal[1][i]
    el[a] = Math.tanh(1.15 * ha(la(cl * .7 + pr * .7))); er[c] = Math.tanh(1.15 * hb(lb(cr * .3 + pl * .7)))
    const into = [(cl + pl) * .3 + wet[0][i], (cr + pr) * .3 + wet[1][i]], tap = room.map((q) => q.b[q.i]), mean = tap.reduce((x, y) => x + y) / 4
    let rl = 0, rr = 0
    room.forEach((q, k) => { q.b[q.i] = q.l(into[k % 2] + .91 * (tap[k] - mean)); q.i = (q.i + 1) % q.b.length; k % 2 ? (rr += tap[k]) : (rl += tap[k]) })
    // The machine: noise through a tight filter that wanders, chopped by a slow motor; under it a low fifth that is always a little out of tune.
    const motor = .45 + .55 * Math.max(0, Math.sin(TAU * 8 * t)) ** 2, where = 420 + 900 * swell(t) + 160 * Math.sin(TAU * .13 * t)
    ;[43.65, 65.1, 87.9].forEach((f, k) => { drone[k] = (drone[k] + f * wow(t) / R) % 1 })
    const saw = drone.reduce((s, p) => s + 2 * p - 1, 0) / 3
    for (const k of [0, 1]) {
      const g = .3 * motor * Math.tanh(1.4 * grind[k](noise(), where * (k ? 1.07 : 1))), dr = .5 * Math.tanh(3 * dl[k](saw))
      const air = mud[k](.9 * chord[k][i] + 1.1 * (k ? pr : pl) + .34 * (k ? rr : rl) + 1.1 * metal[k][i]) + on * (g + .3 * dr) + .004 * on * noise()
      const beat = .62 * Math.tanh(1.9 * drums[k][i]) + D * .5 * Math.tanh(1.8 * low[k][i])
      const v = cut[k](beat + (.25 + .75 * D) * 1.5 * air) + 1.6 * hats[k][i]
      out[k][i] = .86 * Math.tanh(.6 * v) + .08 * Math.tanh(3 * v) // the whole desk is pushed too hard
    }
  }
  const pcm = Buffer.alloc(N * 4)
  for (let i = 0; i < N; i++) for (const k of [0, 1]) pcm.writeInt16LE((out[k][i] * 31000) | 0, i * 4 + 2 * k)
  return pcm
}
