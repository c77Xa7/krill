import { useQuery } from '@tanstack/react-query'
import { Lock } from 'lucide-react'
import { Link } from 'react-router'

import { getSettings } from '@/features/library/api'
import { useIsOwner, useMayEdit } from '@/lib/profile'

/** Shown on every page while read-only mode blocks file writes (T2.5). */
export function ReadOnlyBanner() {
  const owner = useIsOwner()
  const mayEdit = useMayEdit()
  const settings = useQuery({ queryKey: ['library-settings'], queryFn: getSettings })
  // For a profile that may not change files there is nothing to turn off.
  if (!mayEdit || !settings.data?.read_only) return null
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b-2 border-outline bg-surface-raised px-6 py-2 text-[13px]"
    >
      <Lock className="size-4 shrink-0" aria-hidden="true" />
      <span>
        <strong className="font-semibold">Read-only mode.</strong>{' '}
        <span className="max-lg:hidden">Krill does not change any music files. </span>
        {owner ? (
          <>
            <span className="max-lg:hidden">Turn it off in </span>
            <Link
              to="/settings#changing"
              className="relative font-semibold underline underline-offset-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:content-['']"
            >
              Settings
            </Link>
            <span className="max-lg:hidden"> to edit tags and save ratings to files.</span>
          </>
        ) : (
          'Only the owner can turn it off.'
        )}
      </span>
    </div>
  )
}
