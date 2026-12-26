import { TriangleAlert } from 'lucide-react'
import { useRef } from 'react'

import { useHeightVar } from '@/lib/height-var'
import { isInsecure, pageIsHttp, serverUrlStore } from '@/lib/connection'

/** Persistent warning whenever the app or its server is reached over plain HTTP (PROJECT.md 4.1). */
export function HttpBanner() {
  const serverUrl = serverUrlStore.use()
  const insecure = pageIsHttp() || isInsecure(serverUrl)
  if (!insecure) return null
  return <Banner />
}

function Banner() {
  const ref = useRef<HTMLDivElement>(null)
  useHeightVar(ref, '--http-h') // phones: the sticky top rows sit under it
  return (
    <div
      ref={ref}
      role="status"
      className="z-40 flex items-center gap-2 border-b-2 max-lg:sticky max-lg:top-(--safe-top) border-outline bg-warning px-4 py-1.5 text-[13px] font-medium text-warning-foreground"
    >
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      <span>
        <strong className="font-semibold">Insecure connection.</strong>{' '}
        <span className="lg:hidden">Plain HTTP: use HTTPS.</span>
        <span className="max-lg:hidden">
          Krill is reached over plain HTTP, so your password and music travel unencrypted. Use HTTPS, for
          example with Tailscale Serve.
        </span>
      </span>
    </div>
  )
}
