/**
 * A playlist as a chart (decision 244), in the style of Topsters: covers five to a row, and beside each
 * row its albums' names, each with its label and genres under it.
 */
import type { Album } from '@/features/library/api'

const COLS = 5
const COVER = 170
const GAP = 13
/** Two lines of text an album; five albums are as high as their covers. */
const LINES = COVER / COLS
const COVERS = COLS * (COVER + GAP) + GAP
const MAX_TEXT = 1100
const FAMILY = '"JetBrains Mono Variable", ui-monospace, monospace'
const TITLE = `14px ${FAMILY}`
const DETAIL = `12px ${FAMILY}`
/** What browsers still draw: pixels along a side, and altogether. */
const MAX_SIDE = 16_000
const MAX_AREA = 64_000_000

export type ChartAlbum = Pick<Album, 'id' | 'title' | 'album_artist' | 'label' | 'genre' | 'has_art'>

/** An album's two lines, and the number before them in a ranked playlist. */
export const chartText = (a: ChartAlbum, rank: number | null) => ({
  rank: rank === null ? '' : `${rank}. `,
  title: [a.album_artist, a.title].filter((v) => v?.trim()).join(' - '),
  detail: [a.label, a.genre?.split('; ').join(', ')].filter((v) => v?.trim()).join(' - '),
})

/** The picture's size, and how many pixels to draw each of its units with: two where it fits. */
export function chartSize(albums: number, text: number) {
  const width = COVERS + Math.ceil(Math.min(text, MAX_TEXT)) + GAP
  const height = Math.ceil(albums / COLS) * (COVER + GAP) + GAP
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_AREA / (width * height)))
  return { width, height, scale }
}

/** `art` gets a cover's picture; an album without one, or whose picture is lost, has a grey square. */
export async function drawChart(
  albums: ChartAlbum[],
  ranked: boolean,
  art: (albumId: number) => Promise<Blob>,
): Promise<Blob> {
  const texts = albums.map((a, i) => chartText(a, ranked ? i + 1 : null))
  const all = texts.map((t) => t.rank + t.title + t.detail).join('')
  // Only the scripts in it are loaded; without them the system's own font does.
  await Promise.all([TITLE, DETAIL].map((f) => document.fonts.load(f, all))).catch(() => undefined)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser can’t draw the picture.')
  const measure = (font: string, text: string) => {
    ctx.font = font
    return ctx.measureText(text).width
  }
  const indent = Math.max(0, ...texts.map((t) => measure(TITLE, t.rank)))
  const { width, height, scale } = chartSize(
    albums.length,
    indent + Math.max(0, ...texts.flatMap((t) => [measure(TITLE, t.title), measure(DETAIL, t.detail)])),
  )
  if (scale < 0.5) throw new Error('This playlist has too many albums for one picture.')
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  ctx.scale(scale, scale)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)

  const write = (font: string, colour: string, text: string, x: number, y: number) => {
    ctx.font = font
    ctx.fillStyle = colour
    let shown = text
    while (shown && ctx.measureText(shown).width > width - GAP - x + 1)
      shown = `${shown.replace(/…$/, '').slice(0, -1)}…`
    ctx.fillText(shown, x, y)
  }
  const top = (i: number) => GAP + Math.floor(i / COLS) * (COVER + GAP)
  texts.forEach((t, i) => {
    const y = top(i) + (i % COLS) * LINES
    ctx.font = TITLE
    write(TITLE, '#fff', t.rank, COVERS + indent - ctx.measureText(t.rank).width, y + 13)
    write(TITLE, '#fff', t.title, COVERS + indent, y + 13)
    write(DETAIL, '#b8b8b8', t.detail, COVERS + indent, y + 28)
  })

  const cover = async (i: number) => {
    const a = albums[i]
    const x = GAP + (i % COLS) * (COVER + GAP)
    const y = top(i)
    ctx.fillStyle = '#2a2a2a'
    ctx.fillRect(x, y, COVER, COVER)
    if (!a.has_art) return
    const image = await art(a.id)
      .then((blob) => createImageBitmap(blob))
      .catch(() => null)
    if (!image) return
    const side = Math.min(image.width, image.height)
    const [left, over] = [(image.width - side) / 2, (image.height - side) / 2]
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, left, over, side, side, x, y, COVER, COVER)
    image.close()
  }
  let next = 0
  const worker = async () => {
    while (next < albums.length) await cover(next++)
  }
  await Promise.all(Array.from({ length: 8 }, worker))

  return new Promise((done, fail) =>
    canvas.toBlob(
      (blob) => (blob ? done(blob) : fail(new Error('This browser can’t make a picture that large.'))),
      'image/png',
    ),
  )
}
