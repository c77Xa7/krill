import { useQuery } from '@tanstack/react-query'
import { Shuffle } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { call } from '@/features/auth/api'
import { playSimilar } from '@/features/player/auto-dj'
import type { DjFrom } from '@/features/player/player'
import { getClient } from '@/lib/connection'

const SHOWN = 60

/** Endless play from the whole library, a decade or a genre (decision 234). */
export function AutoDjDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('')
  const choices = useQuery({
    queryKey: ['auto-dj'],
    queryFn: () => call(getClient().GET('/api/auto-dj')),
  })
  const start = (from: DjFrom) => {
    playSimilar(from)
    onClose()
  }
  const genres = (choices.data?.genres ?? []).filter((g) =>
    g.genre.toLowerCase().includes(q.trim().toLowerCase()),
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogTitle>Auto-DJ</DialogTitle>
        <DialogDescription>
          Music from your library without end. Tracks you rate highly come up more often, and ones you heard
          lately less.
        </DialogDescription>
        <div className="-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1 pb-1">
          <Button className="self-start" onClick={() => start({ label: 'your whole library' })}>
            <Shuffle aria-hidden="true" /> Play anything
          </Button>
          {choices.isPending && <p className="text-muted-foreground">Loading…</p>}
          {choices.isError && <p className="text-muted-foreground">{choices.error.message}</p>}
          {!!choices.data?.decades.length && (
            <section aria-labelledby="dj-decades" className="flex flex-col gap-2">
              <h3 id="dj-decades" className="font-semibold">
                Decades
              </h3>
              <div className="flex flex-wrap gap-2">
                {choices.data.decades.map((d) => (
                  <Button
                    key={d.decade}
                    variant="outline"
                    size="sm"
                    onClick={() => start({ label: `the ${d.decade}s`, decade: d.decade })}
                  >
                    {d.decade}s
                  </Button>
                ))}
              </div>
            </section>
          )}
          {!!choices.data?.genres.length && (
            <section aria-labelledby="dj-genres" className="flex flex-col gap-2">
              <h3 id="dj-genres" className="font-semibold">
                Genres
              </h3>
              <Input
                type="search"
                aria-label="Search genres"
                placeholder="Search genres"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                {genres.slice(0, SHOWN).map((g) => (
                  <Button
                    key={g.genre}
                    variant="outline"
                    size="sm"
                    className="max-w-full"
                    onClick={() => start({ label: g.genre, genre: g.genre })}
                  >
                    <span className="truncate">{g.genre}</span>
                  </Button>
                ))}
              </div>
              {genres.length > SHOWN && (
                <p className="text-[13px] text-muted-foreground">
                  The {SHOWN} with the most tracks. Search to find the others.
                </p>
              )}
              {!genres.length && <p className="text-muted-foreground">No genre matches.</p>}
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
