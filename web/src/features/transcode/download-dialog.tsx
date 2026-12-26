import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { DialogClose, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { call } from '@/features/auth/api'
import { saveFile } from '@/features/downloads/actions'
import { absolute } from '@/features/player'
import { clientPrefs, getDecisions, useDevicePrefs, type DevicePrefs } from '@/features/transcode/api'
import { getClient } from '@/lib/connection'

type Choice = 'original' | 'transcoded'

/** Which file of a track to save: the original, or a transcoded copy when the server can make one,
 * both labelled by format and bitrate (PROJECT.md 6.11). */
export function DownloadChoice({
  trackId,
  title,
  onDone,
}: {
  trackId: number
  title: string
  onDone: () => void
}) {
  const prefs = useDevicePrefs()
  const asTranscode: DevicePrefs = { ...prefs, policy: 'always' }
  const labels = useQuery({
    queryKey: ['download-labels', trackId, prefs.format, prefs.bitrate],
    queryFn: async () => {
      const [orig, trans] = await Promise.all([
        getDecisions([trackId], clientPrefs({ policy: 'never' })),
        getDecisions([trackId], clientPrefs(asTranscode)),
      ])
      return {
        original: orig[0]?.label ?? 'Original',
        transcoded: trans[0]?.transcoded ? trans[0].label : null,
      }
    },
  })
  const [choice, setChoice] = useState<Choice>('original')
  const download = useMutation({
    mutationFn: async () => {
      const info = await call(
        getClient().POST('/api/tracks/{track_id}/stream', {
          params: { path: { track_id: trackId } },
          body: clientPrefs(choice === 'transcoded' ? asTranscode : { policy: 'never' }),
        }),
      )
      await saveFile(`${absolute(info.url)}&dl=1`, `${title}.${info.source.format}`)
      return info
    },
    onSuccess: (info) => {
      toast.success(`Downloading: ${info.source.label}`)
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const options: [Choice, string][] = labels.data
    ? [
        ['original', labels.data.original],
        ...(labels.data.transcoded ? [['transcoded', labels.data.transcoded] as [Choice, string]] : []),
      ]
    : []

  return (
    <>
      <DialogTitle>Download “{title}”</DialogTitle>
      <DialogDescription>
        {labels.data && !labels.data.transcoded
          ? 'This track downloads as the original file.'
          : 'Choose the original file, or a smaller transcoded copy made with this device’s format and bitrate.'}
      </DialogDescription>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">File to download</legend>
        {options.map(([value, label]) => (
          <label key={value} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="download-choice"
              checked={choice === value}
              onChange={() => setChoice(value)}
              className="size-4 accent-[var(--krill-accent)]"
            />
            <span className="font-mono">{label}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button onClick={() => download.mutate()} disabled={!labels.data || download.isPending}>
          Download
        </Button>
      </div>
    </>
  )
}
