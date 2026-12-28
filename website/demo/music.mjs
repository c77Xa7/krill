// node website/demo/music.mjs <covers folder> [out]: the public demo's five short albums, into website/demo/music. Needs ffmpeg.
// The music is AI-generated: this file, written by an AI, works out every sample. The label says so in Krill too.
// Night Bus Physics is left untidy on purpose, so there is something to put right.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { albums } from '../shots/catalogue.mjs'
const [covers, out = new URL('music', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')] = process.argv.slice(2)
if (!covers) throw new Error('Which folder has the covers? See website/shots/README.md')
const R = 44100, TAU = 2 * Math.PI, hz = (m) => 440 * 2 ** ((m - 69) / 12)
let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
// album: tempo, lowest note, beats with a kick, how loud: kick, hats, snare, bass, chords, melody
const STYLE = {
  'Northern Relay': [128, 33, [0, 1, 2, 3], 1, .5, .25, .8, .5, .25], 'Glass Weather': [66, 36, [], 0, 0, 0, .35, 1, .5],
  'Dub for Empty Halls': [116, 31, [0, 2], .8, .3, .3, 1, .7, .15], 'Night Bus Physics': [172, 34, [0, 2.5], .9, .5, .9, .9, .45, .3],
  'Salt and Neon': [112, 38, [0, 1, 2, 3], .8, .4, .7, .6, .6, .7],
}
const CHORDS = [[0, 3, 7, 10], [-4, 0, 3, 7], [3, 7, 10, 14], [-2, 2, 5, 10], [5, 8, 12, 15]], SCALE = [0, 3, 5, 7, 10, 12, 15]
/** About a minute of stereo 16-bit sound, another piece for each `n`. */
function song([bpm, root, kicks, gKick, gHat, gSnare, gBass, gChord, gLead], n) {
  seed = root * 7919 + n * 104729
  const beat = 60 / bpm, bars = Math.max(4, Math.round((48 + n * 5) / beat / 16) * 4), end = bars * 4 * beat, N = Math.round((end + 3) * R)
  const dry = [new Float32Array(N), new Float32Array(N)], wet = [new Float32Array(N), new Float32Array(N)], base = root + [0, 2, 5, -2][n % 4]
  const add = (bus, t, len, f, pan = 0) => { const s = Math.round(t * R); for (let i = 0; i < len * R && s + i < N; i++) { const v = f(i / R); bus[0][s + i] += v * (1 - pan); bus[1][s + i] += v * (1 + pan) } }
  const order = [0, 1, 2, 3].map(() => CHORDS[Math.floor(rnd() * CHORDS.length)]), riff = Array.from({ length: 16 }, () => (rnd() < .45 ? SCALE[Math.floor(rnd() * SCALE.length)] : null)), line = Array.from({ length: 8 }, () => rnd() < .6)
  for (let b = 0; b < bars; b++) {
    const t = b * 4 * beat, chord = order[Math.floor(b / 2) % 4], full = b >= 2 && b < bars - 2
    if (full || b % 2) for (const k of kicks) add(dry, t + k * beat, .35, (x) => gKick * .8 * Math.exp(-8 * x) * Math.sin(TAU * (46 * x + 5 * (1 - Math.exp(-32 * x)))))
    if (full && gSnare) for (const k of [1, 3]) add(dry, t + k * beat, .2, (x) => gSnare * .35 * Math.exp(-20 * x) * (rnd() * 2 - 1 + .5 * Math.sin(TAU * 185 * x)))
    if (gHat && b > 0) for (let s = 0; s < 8; s++) { let was = 0; add(dry, t + (s / 2) * beat, .05, (x) => { const v = rnd() * 2 - 1, h = v - was; was = v; return gHat * (s % 2 ? .22 : .09) * Math.exp(-70 * x) * h }, s % 2 ? .3 : -.3) }
    if (gBass) for (let s = 0; s < 8; s++) if (line[s] || !s) { const f = hz(base + chord[0] + (s % 3 === 2 ? 12 : 0)), l = beat / (gKick ? 2 : .5); add(dry, t + (s / 2) * beat, l, (x) => gBass * .3 * Math.min(1, x / .01) * Math.max(0, 1 - x / l) * Math.tanh(1.8 * Math.sin(TAU * f * x) + .4 * Math.sin(TAU * 2 * f * x))) }
    const len = 4 * beat * 1.2, slow = gKick ? .3 : 1.6
    chord.forEach((c, i) => { const f = hz(base + 24 + c), d = 1.003 + i * .001; add(wet, t, len, (x) => gChord * .07 * Math.min(1, x / slow) * Math.min(1, (len - x) / 1) * (Math.sin(TAU * f * x) + Math.sin(TAU * f * d * x) + .4 * Math.sin(TAU * 2 * f * x) + .15 * Math.sin(TAU * 3 * f * d * x)), (i - 1.5) / 3) })
    if (gLead && b % 4 > 0) riff.forEach((r, s) => { if (r === null || (b % 2 && s > 11)) return; const f = hz(base + 36 + r); add(wet, t + (s / 4) * beat, .9, (x) => gLead * .16 * Math.min(1, x / .004) * Math.exp(-6 * x) * (Math.sin(TAU * f * x) + .3 * Math.sin(TAU * 2.01 * f * x)), s % 2 ? .4 : -.4) })
  }
  const d = Math.round(.75 * beat * R), pcm = Buffer.alloc(N * 4)
  for (let i = 0; i < N; i++) for (const k of [0, 1]) { if (i >= d) wet[k][i] += .45 * wet[1 - k][i - d]; const fade = Math.min(1, i / R / .5, (N - i) / R / 2.5); pcm.writeInt16LE((Math.tanh(1.1 * (dry[k][i] + wet[k][i])) * fade * 27000) | 0, i * 4 + 2 * k) }
  return pcm
}
rmSync(out, { recursive: true, force: true })
for (const [title, style] of Object.entries(STYLE)) {
  const a = albums.find((x) => x.album === title), flac = title === 'Glass Weather' || title === 'Night Bus Physics', dir = `${out}/${a.artist}/${title}`
  mkdirSync(dir, { recursive: true })
  a.tracks.slice(0, 4).forEach((name, n) => {
    const messy = title === 'Night Bus Physics'
    const tags = { title: name, artist: a.artist, album: title, album_artist: a.artist, track: `${n + 1}/4`, date: messy && n === 3 ? a.year - 1 : a.year, genre: messy && n === 2 ? 'drum & bass' : a.genre, [flac ? 'label' : 'publisher']: 'AI-Generated', comment: 'AI-generated music, made for the Krill demo' }
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', '-', '-i', `${covers}/${String(a.i).padStart(2, '0')}.jpg`, '-map', '0', '-map', '1', ...(flac ? ['-c:a', 'flac'] : ['-c:a', 'libmp3lame', '-b:a', '192k', '-id3v2_version', '4']), '-c:v', 'copy', '-disposition:v', 'attached_pic', '-metadata:s:v', 'comment=Cover (front)', ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), `${dir}/${String(n + 1).padStart(2, '0')} ${name}.${flac ? 'flac' : 'mp3'}`], { input: song(style, n), maxBuffer: 1e8 })
  })
  console.log(title)
}
