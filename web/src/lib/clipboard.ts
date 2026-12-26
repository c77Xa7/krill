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
