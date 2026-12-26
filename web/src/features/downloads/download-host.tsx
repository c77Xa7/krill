import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { plural } from '@/features/library/format'
import { useDevicePrefs } from '@/features/transcode/api'
import { DownloadChoice } from '@/features/transcode/download-dialog'
import { KrillPlayer, type DownloadCollection } from '@/lib/platform'

import { downloadDialog } from './actions'
import { download, downloadChoices, useDownloads, type DownloadRow } from './api'

/** Whether every one of `rows` is already downloaded to this phone. */
function useAllDownloaded(rows: DownloadRow[]): boolean {
  const downloads = useDownloads()
  const done = new Set(downloads.data?.tracks.filter((t) => t.state === 'done').map((t) => t.id))
  return rows.length > 0 && rows.every((r) => done.has(r.id))
}

/** The dialog a Download action opens. Mounted once in the app shell. */
export function DownloadHost() {
  const d = downloadDialog.use()
  if (!d) return null
  const close = () => downloadDialog.set(null)
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        {d.kind === 'app' ? (
          <Choice {...d} onDone={close} />
        ) : (
          <DownloadChoice trackId={d.trackId} title={d.title} onDone={close} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function Choice({
  rows,
  title,
  collection,
  onDone,
}: {
  rows: DownloadRow[]
  title: string
  collection?: DownloadCollection
  onDone: () => void
}) {
  const downloaded = useAllDownloaded(rows)
  const prefs = useDevicePrefs()
  const ids = rows.map((r) => r.id)
  const choices = useQuery({
    queryKey: ['download-choices', ids, prefs.format, prefs.bitrate],
    queryFn: () => downloadChoices(ids),
  })
  const [transcoded, setTranscoded] = useState(false)
  const start = useMutation({
    mutationFn: async () => {
      if (!choices.data) return
      await download(rows, transcoded, choices.data.labels, collection)
    },
    onSuccess: () => {
      toast.success(`Downloading ${rows.length === 1 ? `“${title}”` : plural(rows.length, 'track')}`)
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: () => KrillPlayer.removeDownloads(collection ? { collection } : { trackIds: ids }),
    onSuccess: () => {
      toast.success('Download removed')
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const options: [boolean, string][] = choices.data
    ? [
        [false, choices.data.original],
        ...(choices.data.transcoded ? [[true, choices.data.transcoded] as [boolean, string]] : []),
      ]
    : []
  return (
    <>
      <DialogTitle>Download “{title}”</DialogTitle>
      <DialogDescription>
        {choices.isError
          ? 'Can’t reach the Krill server to start a download.'
          : choices.data && !choices.data.transcoded
            ? 'Downloads as the original files, to play without a network in the app and in Android Auto.'
            : 'The original files, or smaller transcoded copies made with this device’s format and bitrate. Either plays without a network, in the app and in Android Auto.'}
      </DialogDescription>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">What to download</legend>
        {options.map(([value, label]) => (
          <label key={String(value)} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="offline-choice"
              checked={transcoded === value}
              onChange={() => setTranscoded(value)}
              className="size-4 accent-[var(--krill-accent)]"
            />
            <span className="font-mono">{label}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        {downloaded && (
          <Button variant="outline" onClick={() => remove.mutate()} disabled={remove.isPending}>
            Remove download
          </Button>
        )}
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button onClick={() => start.mutate()} disabled={!choices.data || start.isPending}>
          Download
        </Button>
      </div>
    </>
  )
}
