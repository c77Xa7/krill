import { useQuery } from '@tanstack/react-query'
import { ArrowUp, Folder } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'

import { BrowseHeader, Notice } from '@/features/browse/parts'
import { browseFolder } from '@/features/library/api'
import { ColumnChooser, FOLDER_COLUMNS_KEY, FOLDER_LAYOUT, useColumnLayout } from '@/features/tracks/columns'
import { LocalTracksTable } from '@/features/tracks/local-tracks-table'

const href = (folderId: string | null) =>
  folderId ? `/folders?f=${encodeURIComponent(folderId)}` : '/folders'

export function FoldersPage() {
  const [params] = useSearchParams()
  const folderId = params.get('f') ?? undefined
  const listing = useQuery({ queryKey: ['folder', folderId ?? null], queryFn: () => browseFolder(folderId) })
  const [layout, setLayout] = useColumnLayout(FOLDER_COLUMNS_KEY, FOLDER_LAYOUT)

  return (
    <>
      <BrowseHeader title={<span className="font-bold">{listing.data?.name ?? 'Folders'}</span>} />
      {listing.isPending ? (
        <Notice title="Loading…" />
      ) : listing.isError ? (
        <Notice title="Couldn’t open this folder">{listing.error.message}</Notice>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <ul className="flex flex-col">
            {folderId && (
              <li>
                <Link
                  to={href(listing.data.parent_id)}
                  className="flex items-center gap-3 rounded-lg px-2 py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <ArrowUp className="size-4" aria-hidden="true" /> Up one level
                </Link>
              </li>
            )}
            {listing.data.folders.map((f) => (
              <li key={f.folder_id}>
                <Link
                  to={href(f.folder_id)}
                  className="flex items-center gap-3 rounded-lg px-2 py-2 font-medium hover:bg-accent"
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate">{f.name}</span>
                </Link>
              </li>
            ))}
          </ul>
          {listing.data.tracks.length > 0 && (
            <div className="mt-6">
              <div className="mb-2 flex justify-end">
                <ColumnChooser layout={layout} onChange={setLayout} defaults={FOLDER_LAYOUT} />
              </div>
              <LocalTracksTable
                tracks={listing.data.tracks}
                layout={layout}
                onLayoutChange={setLayout}
                label="Tracks in this folder"
              />
            </div>
          )}
          {!folderId && listing.data.folders.length === 0 && (
            <Notice title="No library folders">
              Add one in{' '}
              <Link to="/settings" className="font-semibold underline">
                Settings
              </Link>
              .
            </Notice>
          )}
        </div>
      )}
    </>
  )
}
