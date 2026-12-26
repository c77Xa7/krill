import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router'

import { BrowseHeader, Notice } from '@/features/browse/parts'
import { useSwipeClose } from '@/features/browse/swipe-close'
import { ApiError } from '@/features/auth/api'
import { getAlbum, getTrack } from '@/features/library/api'
import { Cover } from '@/features/library/cover'
import { useAlbumFlags } from '@/features/library/flags'
import { formatDuration, plural, starsText } from '@/features/library/format'
import { DownloadedTick } from '@/features/downloads/downloaded-tick'
import { useAlbumDownloaded } from '@/features/downloads/filter'
import { PlayAll } from '@/features/player/play-all'
import { ALBUM_COLUMNS_KEY, ALBUM_LAYOUT, ColumnChooser, useColumnLayout } from '@/features/tracks/columns'
import { LocalTracksTable } from '@/features/tracks/local-tracks-table'
import { MoreMenu, albumActions } from '@/features/shell/item-actions'
import { focus } from '@/lib/selection'

export function AlbumPage() {
  const id = Number(useParams().albumId)
  const album = useQuery({
    queryKey: ['album', id],
    queryFn: () => getAlbum(id),
    enabled: Number.isInteger(id),
  })
  // Opening an album shows it in the Info panel; clicking a track row then shows the track.
  useEffect(() => {
    if (Number.isInteger(id)) focus.set({ kind: 'album', id })
  }, [id])

  // A plan that changes the album title or album artist regroups the tracks into another album,
  // so this id stops existing: follow one of its tracks (the album data from before the failed
  // refetch is kept) to the album it is in now.
  const navigate = useNavigate()
  const was = album.data?.tracks[0]?.id
  const gone = album.error instanceof ApiError && album.error.status === 404 && was !== undefined
  const moved = useQuery({
    queryKey: ['track', was],
    queryFn: () => getTrack(was ?? 0),
    enabled: gone,
  })
  const movedTo = gone ? moved.data?.album_id : undefined
  useEffect(() => {
    if (movedTo && movedTo !== id) void navigate(`/albums/${movedTo}`, { replace: true })
  }, [movedTo, id, navigate])

  const [layout, setLayout] = useColumnLayout(ALBUM_COLUMNS_KEY, ALBUM_LAYOUT)
  const downloaded = useAlbumDownloaded()
  const swipe = useSwipeClose()
  const issues = useAlbumFlags(Number.isInteger(id), id).get(id) ?? []

  if (album.isPending) return <Notice title="Loading…" />
  if (album.isError) return <Notice title="Couldn’t load this album">{album.error.message}</Notice>
  const a = album.data
  return (
    <>
      <BrowseHeader title={a.title} />
      {/* On wide screens the album column fits the window (the cover shrinks to make room) and only
          the track list scrolls; narrow screens stack and scroll as one. */}
      <div className="min-h-0 flex-1 overflow-y-auto p-6 max-lg:px-4 lg:overflow-hidden lg:py-0">
        <div className="flex flex-col gap-3 lg:h-full lg:gap-8 lg:flex-row lg:items-start">
          <aside
            // Phones: the cover, its buttons and the details are centred (DESIGN.md 3).
            className="flex w-full max-w-80 shrink-0 flex-col gap-3 max-lg:mx-auto max-lg:items-center max-lg:text-center lg:h-full lg:w-72 lg:py-6 xl:w-80"
            aria-label="Album"
          >
            <div className="max-lg:w-full lg:aspect-square lg:min-h-0 lg:@container-size">
              <div ref={swipe} data-hero="" className="relative w-full lg:w-[min(100cqw,100cqh)]">
                <Cover kind="album" id={a.has_art ? a.id : null} size={512} className="w-full shadow-hard" />
                {downloaded(a) && <DownloadedTick className="absolute right-2 bottom-2 size-7" />}
              </div>
            </div>
            <div className="button-row max-lg:justify-center">
              <PlayAll tracks={a.tracks} label={`“${a.title}”`} />
              <ColumnChooser layout={layout} onChange={setLayout} defaults={ALBUM_LAYOUT} />
              <MoreMenu
                label="More album actions"
                actions={() => albumActions({ ...a, track_count: a.tracks.length })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <h2 className="text-xl font-bold break-words">{a.title}</h2>
              {a.album_artist && (
                <p className="text-lg font-semibold">
                  {a.album_artist_id ? (
                    <Link to={`/artists/${a.album_artist_id}`} className="hover:underline">
                      {a.album_artist}
                    </Link>
                  ) : (
                    a.album_artist
                  )}
                </p>
              )}
              {(a.year || a.label) && (
                <p className="text-muted-foreground">
                  {a.year}
                  {a.year && a.label && ' · '}
                  {a.label && (
                    <Link to={`/labels/${encodeURIComponent(a.label)}`} className="hover:underline">
                      {a.label}
                    </Link>
                  )}
                </p>
              )}
              {a.rating && (
                <p role="img" aria-label={`Rated ${a.rating / 20} stars`}>
                  {starsText(a.rating)}
                </p>
              )}
              {a.genre && <p className="text-muted-foreground">{a.genre}</p>}
              <p className="text-muted-foreground">
                {[
                  plural(a.track_count, 'track'),
                  a.disc_count > 1 && plural(a.disc_count, 'disc'),
                  formatDuration(a.duration),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            {issues.length > 0 && (
              <ul aria-label="Issues" className="flex flex-col gap-1 text-[13px]">
                {issues.map((issue) => (
                  <li key={issue} className="flex items-center gap-2 text-muted-foreground">
                    <TriangleAlert className="size-4 shrink-0 text-foreground" aria-hidden="true" />
                    {issue}
                  </li>
                ))}
              </ul>
            )}
          </aside>
          <div className="min-w-0 flex-1 lg:-mx-6 lg:h-full lg:overflow-y-auto lg:p-6">
            <LocalTracksTable
              tracks={a.tracks}
              layout={layout}
              onLayoutChange={setLayout}
              label="Tracks"
              phoneArtist={/^(various artists|va)$/i.test(a.album_artist?.trim() ?? '')}
            />
          </div>
        </div>
      </div>
    </>
  )
}
