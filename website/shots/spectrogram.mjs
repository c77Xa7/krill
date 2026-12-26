// node website/shots/spectrogram.mjs: the spectrogram strip, drawn from made-up music with the filter Krill uses.
// Left the original, right the same music after a trip through a 128 kbps MP3. Needs ffmpeg.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const at = (f) => fileURLToPath(new URL(`out/raw/${f}`, import.meta.url)), sr = 44100, secs = 12, n = sr * secs, x = new Float64Array(n), beat = 60 / 126
mkdirSync(at(''), { recursive: true })
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const add = (when, dur, f) => { const i = Math.round(when * sr), m = Math.min(Math.round(dur * sr), n - i); for (let k = 0; k < m; k++) x[i + k] += f(k / sr) }
const hiss = (vol, decay) => (t) => rnd() * vol * Math.exp(-t * decay)
for (let b = 0; b < secs / beat; b++) {
  const a = b * beat
  add(a, .3, (t) => Math.sin(2 * Math.PI * (45 * t + 3 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 9) * .9); add(a, .03, hiss(.4, 140))
  add(a + beat / 2, .22, hiss(.3, 16)); add(a + beat / 4, .07, hiss(.18, 60)); add(a + beat * .75, .07, hiss(.18, 60))
  if (b % 2) add(a, .25, hiss(.35, 14))
}
;[...Array(8)].forEach((_, i) => { for (const f of [[110, 220, 277, 330], [98, 196, 247, 294], [123, 247, 294, 370], [82, 165, 208, 247]][i % 4]) for (let h = 1; f * h < 21000 && h < 60; h++) add(i * 1.5, 1.5, (t) => Math.sin(2 * Math.PI * f * h * t + h) / h ** .9 * Math.min(1, t * 4) * Math.exp(-t * 1.1) * .05) })
for (let i = 0; i < n; i++) x[i] += rnd() * .008
const top = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), pcm = Int16Array.from(x, (v) => (v / top) * 29000)
writeFileSync(at('spec.pcm'), Buffer.from(pcm.buffer))
const ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a]), raw = ['-f', 's16le', '-ar', sr, '-ac', '1', '-i', at('spec.pcm')]
ff(...raw, '-b:a', '128k', at('spec.mp3'))
const draw = '[0:a:0]aformat=channel_layouts=mono,showspectrumpic=s=1024x512:legend=0'
ff(...raw, '-filter_complex', draw, '-frames:v', '1', at('spec-flac.png'))
ff('-i', at('spec.mp3'), '-filter_complex', draw, '-frames:v', '1', at('spec-mp3.png'))
