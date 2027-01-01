import { KrillPlayer, isNative } from '@/lib/platform'

export async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** A name as a file name. */
export const safeName = (name: string, other: string) =>
  name.replace(/[^\p{L}\p{N} ._-]/gu, '_').trim() || other

/** Saves a file made in the browser: its download, or the phone's Downloads folder, as Android's web
 * view cannot. */
export async function saveBlob(blob: Blob, name: string) {
  if (isNative()) return KrillPlayer.saveData({ data: await toBase64(blob), name, type: blob.type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
