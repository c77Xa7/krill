/** Share → Chart image: the picture, to copy or to save (chart.ts). */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Download } from 'lucide-react'
import { useEffect, useMemo } from 'react'

import { Button } from '@/components/ui/button'
import { DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { fetchArt } from '@/features/library/api'
import { albumIds, listAlbums, listEntries, type Playlist } from '@/features/playlists/api'
import { drawChart } from '@/features/playlists/chart'
import { canCopyImages, copyImage } from '@/lib/clipboard'
import { safeName, saveBlob } from '@/lib/save'
import { isNative } from '@/lib/platform'
import { toast } from '@/lib/toast'

export function ChartForm({ playlist: p }: { playlist: Playlist }) {
  const qc = useQueryClient()
  const chart = useQuery({
    queryKey: ['playlist-chart', p.id],
    queryFn: async () => {
      const albums = await listAlbums(albumIds(await listEntries(p.id)))
      if (!albums.length) throw new Error('This playlist has no albums.')
      return drawChart(albums, p.ranked, (id) =>
        qc.fetchQuery({
          queryKey: ['art', 'album', id, 512],
          queryFn: () => fetchArt('album', id, 512),
          staleTime: Infinity,
        }),
      )
    },
    // Drawn anew each time: the playlist may have changed.
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  })
  const image = chart.data
  const url = useMemo(() => (image ? URL.createObjectURL(image) : null), [image])
  // A little later, as in cover.tsx.
  useEffect(() => () => void (url && setTimeout(() => URL.revokeObjectURL(url), 60_000)), [url])
  const save = async () => {
    if (!image) return
    try {
      await saveBlob(image, `${safeName(p.name, 'playlist')}.png`)
      if (isNative()) toast.success('Saved in the phone’s Downloads folder.')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return (
    <>
      <div>
        <DialogTitle>Chart Image</DialogTitle>
        <DialogDescription>The albums of {p.name} as one picture.</DialogDescription>
      </div>
      {chart.isError && <p className="text-destructive">{chart.error.message}</p>}
      {chart.isPending && (
        <p role="status" className="text-muted-foreground">
          Drawing the chart…
        </p>
      )}
      {url && (
        <div
          tabIndex={0}
          role="region"
          aria-label="Chart"
          className="min-h-0 overflow-auto rounded-lg border-2 border-outline bg-black"
        >
          <img src={url} alt={`Chart of the albums in ${p.name}`} className="w-full" />
        </div>
      )}
      {url && !canCopyImages() && (
        <p className="text-[13px] text-muted-foreground">
          The browser only lets Krill copy a picture over HTTPS. Save it, or right-click it (on a phone touch
          and hold it) and copy it there.
        </p>
      )}
      <div className="flex justify-end gap-2">
        {canCopyImages() && (
          <Button variant="outline" disabled={!image} onClick={() => image && void copyImage(image)}>
            <Copy aria-hidden="true" /> Copy
          </Button>
        )}
        <Button disabled={!image} onClick={() => void save()}>
          <Download aria-hidden="true" /> Save
        </Button>
      </div>
    </>
  )
}
