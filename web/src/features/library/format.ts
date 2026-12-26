export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds) return '–'
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? word : many}`
}

/** A rating (10 per half star) as stars: 70 is ★★★½. */
export function starsText(rating: number | null | undefined): string {
  const half = Math.round((rating ?? 0) / 10)
  return '★'.repeat(Math.floor(half / 2)) + (half % 2 ? '½' : '')
}
