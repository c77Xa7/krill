import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { KrillPlayer, isNative } from '@/lib/platform'

const TYPES = ['image/png', 'image/jpeg']

/** The image in a paste event or a clipboard read, or why there is none. */
export function pickImage(blobs: Blob[]): Blob | string {
  const image = blobs.find((b) => TYPES.includes(b.type))
  if (image) return image
  return blobs.some((b) => b.type.startsWith('image/'))
    ? 'Krill takes JPEG or PNG images. Copy the image as one of those, then try again.'
    : 'The clipboard has no image. Copy an image, then try again.'
}

/** Paste image: reads the image on the clipboard and hands it to `save` (the cover art plan or
 * the picture upload). Where the browser does not allow reading the clipboard, the user presses
 * Ctrl+V in the dialog instead. */
export function PasteImageDialog({
  what,
  save,
  onClose,
}: {
  what: string
  save: (image: Blob) => Promise<void>
  onClose: () => void
}) {
  const [message, setMessage] = useState('Reading the clipboard…')
  const [waiting, setWaiting] = useState(false)
  const busy = useRef(false)

  async function take(found: Blob | string) {
    if (typeof found === 'string') return setMessage(found)
    if (busy.current) return
    busy.current = true
    try {
      await save(found)
      onClose()
    } catch (e) {
      busy.current = false
      setMessage((e as Error).message)
    }
  }

  useEffect(() => {
    let live = true
    const read = async () => {
      try {
        if (isNative()) {
          const { image } = await KrillPlayer.readClipboardImage()
          const bytes = image && Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0))
          if (live) void take(pickImage(image && bytes ? [new Blob([bytes], { type: image.type })] : []))
          return
        }
        if (!navigator.clipboard?.read) throw new Error('unsupported')
        const blobs: Blob[] = []
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find((t) => t.startsWith('image/'))
          if (type) blobs.push(await item.getType(type))
        }
        if (live) void take(pickImage(blobs))
      } catch (e) {
        // No permission, or no clipboard API: a paste event still carries the image.
        if (live && isNative()) setMessage((e as Error).message)
        else if (live) {
          setWaiting(true)
          setMessage(
            `${(e as Error).name === 'NotAllowedError' ? 'The browser did not allow Krill to read the clipboard.' : 'Krill can’t read the clipboard here.'} Press Ctrl+V (⌘V on a Mac) to paste the image.`,
          )
        }
      }
    }
    void read()
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault()
      void take(pickImage([...(e.clipboardData?.files ?? [])]))
    }
    window.addEventListener('paste', onPaste)
    return () => {
      live = false
      window.removeEventListener('paste', onPaste)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the clipboard once, when opened
  }, [])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>Paste Image</DialogTitle>
        <DialogDescription>For {what}.</DialogDescription>
        <p role="status" className="text-[13px]">
          {message}
        </p>
        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            {waiting ? 'Cancel' : 'Close'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
