import { Link } from 'react-router'

import { isInsecure } from '@/lib/connection'

/** Shows which server the form talks to, with a way back to change it. */
export function ServerChip({ url }: { url: string }) {
  const host = url.replace(/^https?:\/\//, '')
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border-2 border-outline bg-surface-raised px-3 py-2">
      <span className="min-w-0 truncate font-mono text-[12px]">
        <span className="text-muted-foreground">{isInsecure(url) ? 'http://' : 'https://'}</span>
        {host}
      </span>
      <Link
        to="/connect"
        className="shrink-0 text-[13px] font-semibold underline decoration-2 underline-offset-3 hover:decoration-primary"
      >
        Change
      </Link>
    </div>
  )
}
