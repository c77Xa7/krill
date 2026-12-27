// node website/shots/video.mjs [portrait|landscape] [music]: cuts out/video's clips (video-clips.mjs) into the Google Play preview,
// 30 seconds on tune.mjs: out/video/krill-play-<shape>.mp4. `music` only changes the sound of finished videos. Needs ffmpeg.
import { execFile, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { tune } from './tune.mjs'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test')
const at = (p) => new URL(p, import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), DIR = at('out/video/')
const ff = (...a) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...a])
const BAR = 2, SCENE = 2 * BAR, SLIDE = .25 // seconds: 120 beats a minute, a scene every two bars
// [clip, where it starts, colour, caption]
const SCENES = [
  ['albums', .5, '#C6FF00', 'All your music, from your own server'],
  ['playing', .45, '#FF2E88', 'Plays your files as they are'],
  ['lyrics', .4, '#5CC8FF', 'Lyrics that follow the song'],
  ['eq', .6, '#FF5F1F', 'A ten-band equalizer'],
  ['playlist', .4, '#FFE600', 'Playlists, folders and smart lists'],
  ['radio', .5, '#B79CFF', 'Internet radio built in'],
  ['colour', 0, '#5CFFC9', 'In the colours you pick'],
]
const SHAPES = {
  portrait: { w: 1080, h: 1920, pw: 696, px: 192, py: 356, text: 'left:64px;right:64px;top:0;height:340px;font-size:104px;text-align:center;justify-content:center' },
  landscape: { w: 1920, h: 1080, pw: 456, px: 1290, py: 46, text: 'left:120px;width:1130px;top:0;height:1080px;font-size:138px' },
}

const font = readFileSync(at('../public/fonts/space-grotesk-latin-wght-normal.woff2')).toString('base64')
const mark = /<symbol id="wordmark"[\s\S]*?<\/symbol>/.exec(readFileSync(at('../public/index.html'), 'utf8'))[0]
const args = process.argv.slice(2), music = args.includes('music'), only = args.filter((a) => a !== 'music'), shapes = Object.entries(SHAPES).filter(([n]) => !only.length || only.includes(n))
const total = SCENES.length * SCENE + BAR, sound = ['-f', 's16le', '-ar', '44100', '-ac', '2', '-i', `${DIR}tune.pcm`]
const FADE = `volume=-2dB,afade=t=out:st=${total - .8}:d=0.8`, AAC = ['-t', String(total), '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-movflags', '+faststart']
writeFileSync(`${DIR}tune.pcm`, tune(total, total - BAR))
if (music) {
  for (const [name] of shapes) {
    const file = `${DIR}krill-play-${name}.mp4`
    await ff('-i', file, ...sound, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-af', FADE, ...AAC, `${DIR}new.mp4`)
    renameSync(`${DIR}new.mp4`, file)
  }
  process.exit()
}
const b = await chromium.launch()
await Promise.all(shapes.map(async ([name, s]) => {
  const ph = Math.round(s.pw * 844 / 390 / 2) * 2, page = await b.newPage({ viewport: { width: s.w, height: s.h } })
  const draw = async (file, body, bg) => { await page.setContent(`<style>@font-face{font-family:G;src:url(data:font/woff2;base64,${font});font-weight:300 700}*{margin:0;box-sizing:border-box}body{background:${bg};width:${s.w}px;height:${s.h}px;overflow:hidden;font:700 100px/1.02 G;letter-spacing:-.045em;color:#0d0d0d}.t{position:absolute;display:flex;align-items:center;text-wrap:balance}.p{position:absolute;left:${s.px - 10}px;top:${s.py - 10}px;width:${s.pw + 20}px;height:${ph + 20}px;background:#0d0d0d;border-radius:58px;box-shadow:18px 18px 0 #0d0d0d}</style><svg width="0" height="0" style="position:absolute">${mark}</svg>${body}`); await page.evaluate(() => document.fonts.ready); await page.screenshot({ path: file, omitBackground: bg === 'transparent' }) }
  for (const [clip, , colour, text] of SCENES) await draw(`${DIR}${name}-${clip}.png`, `<div class="t" style="${s.text}"><div>${text}</div></div><div class="p"></div>`, colour)
  await draw(`${DIR}${name}-end.png`, `<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:56px;text-align:center"><svg style="width:760px;height:260px"><use href="#wordmark"/></svg><div style="font-size:72px;letter-spacing:-.03em;line-height:1.15;max-width:900px;text-wrap:balance">Made for your own Krill server, which is free.</div></div>`, '#C6FF00')
  await draw(`${DIR}${name}-mask.png`, `<div style="position:absolute;inset:0;background:#000"></div><div style="position:absolute;left:0;top:0;width:${s.pw}px;height:${ph}px;border-radius:48px;background:#fff"></div>`, '#000')
  await page.close()
  const len = SCENE + SLIDE, parts = SCENES.map(([clip]) => `${DIR}${name}-${clip}.mp4`)
  const out = ['-r', '30', '-c:v', 'libx264', '-crf', '14', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-threads', '3']
  const put = `[v]scale=${s.pw}:${ph}:flags=lanczos,setsar=1,format=rgba[p];[2]crop=${s.pw}:${ph}:0:0,format=gray[m];[p][m]alphamerge[q];[0][q]overlay=${s.px}:${s.py}:shortest=0,format=yuv420p`
  for (const [i, [clip, from]] of SCENES.entries()) {
    const src = clip === 'colour' ? [0, 1, 2, 3].flatMap((n) => ['-loop', '1', '-framerate', '30', '-t', n === 3 ? '1.25' : '1', '-i', `${DIR}colour${n}.png`]) : ['-ss', String(from), '-i', `${DIR}${clip}.mp4`]
    const img = (f) => ['-loop', '1', '-framerate', '30', '-t', String(len), '-i', f]
    const graph = clip === 'colour' ? `[2][3][4][5]concat=n=4:v=1[v];${put.replace('[2]crop', '[1]crop')}` : `[1]tpad=stop_mode=clone:stop_duration=${len}[v];${put}`
    await ff(...img(`${DIR}${name}-${clip}.png`), ...(clip === 'colour' ? img(`${DIR}${name}-mask.png`) : []), ...src, ...(clip === 'colour' ? [] : img(`${DIR}${name}-mask.png`)), '-filter_complex', graph, '-t', String(len), ...out, parts[i])
  }
  // Each scene slides over the one before, on the beat.
  let g = [...SCENES, 0].map((_, i) => `[${i}]fps=30,settb=1/30,setsar=1,format=yuv420p[s${i}];`).join(''), last = 's0'
  for (let i = 1; i <= SCENES.length; i++) { g += `[${last}][s${i}]xfade=transition=${name === 'portrait' ? 'slideup' : 'slideleft'}:duration=${SLIDE}:offset=${i * SCENE}[x${i}];`; last = `x${i}` }
  await ff(...parts.flatMap((p) => ['-i', p]), '-loop', '1', '-framerate', '30', '-t', String(BAR + SLIDE), '-i', `${DIR}${name}-end.png`, ...sound,
    '-filter_complex', `${g}[${last}]format=yuv420p[vo];[${SCENES.length + 1}:a]${FADE}[ao]`, '-map', '[vo]', '-map', '[ao]', '-r', '30', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-threads', '4', '-pix_fmt', 'yuv420p', ...AAC, `${DIR}krill-play-${name}.mp4`)
  console.log(name, execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=width,height,codec_name', '-of', 'csv=p=0', `${DIR}krill-play-${name}.mp4`]).toString().replace(/\s+/g, ' '))
}))
await b.close()
