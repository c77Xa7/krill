// node website/shots/library.mjs <out>: the demo library. Tones made by ffmpeg, tags from catalogue.mjs,
// covers from <out>/../covers. A few files are left untidy on purpose, for the Health and tag shots.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { promisify } from 'node:util'
import { albums } from './catalogue.mjs'
const run = promisify(execFile), out = process.argv[2], tmp = `${out}-base`
if (existsSync(out) && !existsSync(`${out}/manifest.json`)) throw new Error(`${out} is not a generated library`)
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true }); mkdirSync(tmp, { recursive: true })
const ff = (...a) => run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', ...a])
async function pool(jobs, n = Math.max(1, availableParallelism() - 3)) { const it = jobs[Symbol.iterator](); await Promise.all(Array.from({ length: n }, async () => { for (const j of it) await j() })) }
// Nine base loops: kick, bass, chord and hats at different tempos and keys, with parts that come and go.
const bases = [[132, 55, 1], [124, 49, 1], [172, 46, 1], [76, 65, .25], [96, 41, .7], [140, 52, 1], [68, 73, 0], [110, 58, .5], [128, 44, 1]]
await pool(bases.map(([bpm, f, k], i) => () => { const p = 60 / bpm, on = (n) => `gt(mod(floor(t/${(p * 32).toFixed(4)})+${i},${n}),0)`
  const e = `${k}*0.5*sin(2*PI*(48*mod(t,${p})+22*(1-exp(-30*mod(t,${p})))/3))*exp(-7*mod(t,${p}))*${on(5)}+0.16*sin(2*PI*${f}*2*t)*exp(-4*mod(t+${p / 2},${p / 2}))*${on(4)}+0.07*(sin(2*PI*${f * 4}*t)+sin(2*PI*${(f * 4.757).toFixed(3)}*t)+sin(2*PI*${(f * 5.993).toFixed(3)}*t)+0.5*sin(2*PI*${(f * 14.27).toFixed(3)}*t))*(0.55+0.45*sin(2*PI*t/${(p * 16).toFixed(3)}))+${k}*0.09*(random(0)-0.5)*exp(-38*mod(t+${p / 2},${p}))*${on(3)}+0.004*(random(1)-0.5)`
  return ff('-f', 'lavfi', '-i', `aevalsrc='${e}':s=44100:d=240`, '-c:a', 'pcm_s16le', `${tmp}/${i}.wav`) }))
const clean = (s) => s.replace(/[<>:"/\\|?*]/g, '_')
const jobs = [], add = (a, n, title, fmt, path, over = {}) => jobs.push(() => { const seed = a.i * 31 + n * 17, d = 176 + (seed * 53) % 238, pitch = (.9 + ((seed * 7) % 21) / 100).toFixed(3)
  const tags = { title, artist: a.artist, album: a.album, album_artist: a.artist, track: `${n}/${a.tracks.length}`, date: a.year, genre: a.genre, [fmt === 'mp3' ? 'publisher' : 'label']: a.label, ...over }
  const f = `${out}/${path}`; mkdirSync(f.replace(/\/[^/]+$/, ''), { recursive: true })
  return ff('-stream_loop', '-1', '-i', `${tmp}/${a.i % bases.length}.wav`, '-i', `${out}/../covers/${String(a.i).padStart(2, '0')}.jpg`, '-map', '0:a', '-map', '1:v', '-t', String(d), '-af', `asetrate=${Math.round(44100 * pitch)},aresample=44100,afade=t=in:d=6,afade=t=out:st=${d - 9}:d=9`, '-ac', '2',
    ...(fmt === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '4'] : ['-c:a', 'flac', '-sample_fmt', 's16']), '-c:v', 'copy', '-disposition:v', 'attached_pic', '-metadata:s:v', 'comment=Cover (front)',
    ...Object.entries(tags).filter(([, v]) => v).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), f) })
for (const a of albums) a.tracks.forEach((t, k) => { const n = k + 1, o = {}
  if (a.album === 'Hard Shoulder' && n > 2) o.genre = 'drum & bass'
  if (a.album === 'Substation' && n > 3) o.date = '2020'
  if (a.album === 'Peat') o.date = ''
  if (a.album === 'Second Summer' && n === 3) o.track = ''
  add(a, n, t, a.fmt, `${clean(a.artist)}/${a.year} - ${clean(a.album)}/${String(n).padStart(2, '0')} - ${clean(t)}.${a.fmt}`, o) })
for (const name of ['Unity Gain', 'Northern Relay']) { const a = albums.find((x) => x.album === name); a.tracks.forEach((t, k) => add(a, k + 1, t, 'mp3', `Old Downloads/${clean(name)}/${String(k + 1).padStart(2, '0')} ${clean(t)}.mp3`)) }
await pool(jobs)
rmSync(tmp, { recursive: true, force: true })
writeFileSync(`${out}/manifest.json`, '{"made_by":"website/shots/library.mjs"}\n')
console.log(jobs.length, 'files')
