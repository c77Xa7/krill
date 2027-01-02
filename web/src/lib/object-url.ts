import { useEffect, useMemo, useRef } from 'react'

/** An object URL for a picture that was fetched, let go when it is no longer shown. */
export function useObjectUrl(blob: Blob | null | undefined): string | null {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob])
  // Let go a little later: React's development mode takes every effect down and up again once, and
  // the picture is still shown then.
  const leaving = useRef<{ url: string; timer: ReturnType<typeof setTimeout> } | null>(null)
  useEffect(() => {
    if (!url) return
    if (leaving.current?.url === url) clearTimeout(leaving.current.timer)
    return () => {
      leaving.current = { url, timer: setTimeout(() => URL.revokeObjectURL(url), 1000) }
    }
  }, [url])
  return url
}
