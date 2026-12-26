import { WifiOff } from 'lucide-react'
import { Link } from 'react-router'

import { isNative, nativeNetwork } from '@/lib/platform'

/** Android without a network (T11.3): the library needs the server, downloads do not. */
export function OfflineBanner() {
  const { online } = nativeNetwork.use()
  if (!isNative() || online) return null
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b-2 border-outline bg-warning px-6 py-2 text-[13px] font-semibold text-warning-foreground"
    >
      <WifiOff className="size-4 shrink-0" aria-hidden="true" />
      <span>
        You’re offline.{' '}
        <Link to="/downloads" className="underline">
          Your downloads still play.
        </Link>
      </span>
    </div>
  )
}
