import { KrillPlayer, isNative } from '@/lib/platform'
import { toBase64 } from '@/lib/save'
import { toast } from '@/lib/toast'

/** Puts text on the clipboard and says so. Over plain HTTP browsers have no clipboard API: then it
 * is copied from a text box made for it. */
export async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const box = document.createElement('textarea')
    box.value = text
    box.style.cssText = 'position:fixed;opacity:0'
    document.body.append(box)
    box.select()
    const copied = document.execCommand('copy')
    box.remove()
    if (!copied) return void toast.error('Couldn’t copy: the browser did not allow it.')
  }
  toast.success(done)
}

/** Browsers copy pictures over HTTPS only; the Android app does it itself. */
export const canCopyImages = () => isNative() || 'write' in (navigator.clipboard ?? {})

/** Puts a PNG on the clipboard and says so. */
export async function copyImage(image: Blob) {
  try {
    if (isNative()) await KrillPlayer.copyImage({ data: await toBase64(image) })
    else await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
  } catch {
    return void toast.error('Couldn’t copy the picture. Save it instead.')
  }
  toast.success('Copied the picture')
}
