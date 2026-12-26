import type { ReactNode } from 'react'

/** A list kept out of the way under a header that opens it: past scans, backups, share links.
 * `<details>` slides open and closed (index.css). */
export function Fold({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <details className="rounded-lg border-2 border-outline">
      <summary className="cursor-pointer rounded-md px-3 py-2.5 text-sm font-semibold hover:bg-accent">
        {title}
        {count != null && (
          <span className="ml-2 font-mono text-[12px] font-normal text-muted-foreground tabular-nums">
            {count.toLocaleString()}
          </span>
        )}
      </summary>
      <div className="px-3 pt-1 pb-3">{children}</div>
    </details>
  )
}
