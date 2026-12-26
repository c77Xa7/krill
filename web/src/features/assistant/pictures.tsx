import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { getChatImage } from '@/features/assistant/api'

export const MAX_PICTURES = 4 // app/assistant/images.py
const MAX_SIDE = 1568

/** A picked or pasted picture as a smaller JPEG data URL, so a phone photo uploads quickly. The
 * server makes one again and leaves out where it was taken. */
export async function shrink(file: File): Promise<string> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error(`${file.name || 'That file'} is not a picture Krill can read.`)
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const c = canvas.getContext('2d')
  if (!c) throw new Error('This browser cannot read pictures.')
  c.fillStyle = '#fff' // behind what is see-through
  c.fillRect(0, 0, canvas.width, canvas.height)
  c.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.85)
}

/** The pictures about to be sent, each with a way to take it out again. */
export function PictureRow({ pictures, onRemove }: { pictures: string[]; onRemove: (i: number) => void }) {
  return (
    <ul aria-label="Pictures to send" className="flex flex-wrap gap-2">
      {pictures.map((src, i) => (
        <li key={i} className="relative">
          <img
            src={src}
            alt={`Picture ${i + 1}`}
            className="size-14 rounded-md border-2 border-outline object-cover"
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={`Remove picture ${i + 1}`}
            className="absolute -top-2.5 -right-2.5 size-6 bg-surface-raised"
            onClick={() => onRemove(i)}
          >
            <X aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** A picture in the chat: just sent (its data URL) or from the server (its id). */
export function ChatPicture({ picture }: { picture: string | number }) {
  const stored = useQuery({
    queryKey: ['assistant-image', picture],
    queryFn: () => getChatImage(picture as number),
    enabled: typeof picture === 'number',
    staleTime: Infinity,
  })
  const src = typeof picture === 'string' ? picture : stored.data
  if (!src)
    return (
      <span className="flex size-24 items-center justify-center rounded-md border-2 border-outline text-[12px]">
        {stored.isError ? 'No picture' : '…'}
      </span>
    )
  return (
    <img
      src={src}
      alt="Sent picture"
      className="max-h-48 max-w-full rounded-md border-2 border-outline object-contain"
    />
  )
}
