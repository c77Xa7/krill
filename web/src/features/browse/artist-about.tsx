import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { getArtistAbout } from '@/features/library/api'
import { cn } from '@/lib/utils'

/** Longer than this is folded behind "Show more". */
const LONG = 400

/** The artist's biography and similar artists, when the owner has these looked up (decision 238). */
export function ArtistAbout({ id }: { id: number }) {
  const { data } = useQuery({
    queryKey: ['artist', id, 'about'],
    queryFn: () => getArtistAbout(id),
    staleTime: 60 * 60_000,
    retry: false,
  })
  const [open, setOpen] = useState(false)
  if (!data) return null
  const { biography: bio, similar } = data
  const here = similar.filter((a) => a.artist_id !== null)
  const others = similar.filter((a) => a.artist_id === null)
  return (
    <>
      {bio && (
        <section aria-labelledby="artist-about" className="mt-8 max-w-prose">
          <h2 id="artist-about" className="mb-2 text-lg font-bold">
            About
          </h2>
          <p
            className={cn(
              'text-[15px] whitespace-pre-line',
              !open && bio.text.length > LONG && 'line-clamp-5',
            )}
          >
            {bio.text}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
            {bio.text.length > LONG && (
              <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? 'Show less' : 'Show more'}
              </Button>
            )}
            <span>
              From{' '}
              <a href={bio.url} target="_blank" rel="noreferrer" className="underline">
                Wikipedia
              </a>
              , CC BY-SA 4.0
            </span>
          </div>
        </section>
      )}
      {similar.length > 0 && (
        <section aria-labelledby="artist-similar" className="mt-8 max-w-prose">
          <h2 id="artist-similar" className="mb-2 text-lg font-bold">
            Similar Artists
          </h2>
          {here.length > 0 && (
            <ul aria-label="In your library" className="mb-3 flex flex-wrap gap-2">
              {here.map((a) => (
                <li key={a.artist_id}>
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/artists/${a.artist_id}`}>{a.name}</Link>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {here.length > 0 ? 'Not in your library' : 'None in your library'}:{' '}
              {others.map((a) => a.name).join(', ')}
            </p>
          )}
          <p className="mt-2 text-[13px] text-muted-foreground">From Deezer</p>
        </section>
      )}
    </>
  )
}
