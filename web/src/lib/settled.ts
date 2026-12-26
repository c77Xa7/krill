import { useEffect, useState } from 'react'

const LATE = 400 // ms

/** Whether to open a dialog whose form needs data: once it is here, so the form opens at its full
 * size, or after a moment without it. `key` names what it opens for (null: nothing). */
export function useSettled(key: string | null, pending: boolean): boolean {
  const [late, setLate] = useState<string | null>(null)
  useEffect(() => {
    if (key === null) return
    const t = setTimeout(() => setLate(key), LATE)
    return () => {
      clearTimeout(t)
      setLate(null)
    }
  }, [key])
  return key !== null && (!pending || late === key)
}
