import { Folder as FolderIcon, ListMusic, Sparkles } from 'lucide-react'

import { Cover } from '@/features/library/cover'
import type { Playlist } from '@/features/playlists/api'
import { cn } from '@/lib/utils'

const FRAME = 'aspect-square overflow-hidden rounded-sm border-2 border-outline bg-surface-raised'

/** The first four albums' covers in a square; with fewer than four, the first one alone. */
function Covers({ ids, size, className }: { ids: number[]; size: 96 | 256 | 512; className?: string }) {
  if (ids.length < 4) return <Cover kind="album" id={ids[0]} size={size} className={className} />
  return (
    <div className={cn(FRAME, 'grid grid-cols-2', className)}>
      {ids.slice(0, 4).map((id) => (
        <Cover
          key={id}
          kind="album"
          id={id}
          size={size === 512 ? 256 : size}
          className="rounded-none border-0"
        />
      ))}
    </div>
  )
}

/** A playlist's picture: the user's own, else its first albums' covers, else its kind's icon. */
export function PlaylistArt({
  playlist: p,
  size = 256,
  className,
}: {
  playlist: Playlist
  size?: 96 | 256 | 512
  className?: string
}) {
  const Icon = p.kind === 'smart' ? Sparkles : ListMusic
  if (p.has_picture) return <Cover kind="playlist" id={p.id} size={size} className={className} />
  if (p.cover_album_ids.length) return <Covers ids={p.cover_album_ids} size={size} className={className} />
  return (
    <div className={cn(FRAME, 'flex items-center justify-center text-muted-foreground', className)}>
      <Icon className="size-1/3" aria-hidden="true" />
    </div>
  )
}

/** A folder's tile: a folder on a raised square, with its playlists' covers small on its front. */
export function FolderArt({ playlists, className }: { playlists: Playlist[]; className?: string }) {
  return (
    <div className={cn(FRAME, 'relative flex items-center justify-center', className)}>
      <FolderIcon className="size-4/5 text-muted-foreground" strokeWidth={1} aria-hidden="true" />
      <div className="absolute inset-x-[22%] top-[42%] grid grid-cols-3 gap-[4%]">
        {playlists.slice(0, 3).map((p) => (
          <PlaylistArt key={p.id} playlist={p} size={96} className="border" />
        ))}
      </div>
    </div>
  )
}
