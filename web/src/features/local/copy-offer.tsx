import { useMutation, useQueryClient } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { plural } from '@/features/library/format'
import { addMix, addStation, listMixes, listStations, setStationImage } from '@/features/radio/api'
import { useLocal } from '@/lib/connection'
import { toast } from '@/lib/toast'

import { copyAnswered, mixStore, stationStore } from './server'

/** Copies what this device kept without a server into the profile now signed in. What the profile has
 * already, by its address, is left out, so doing it twice is safe. */
export async function copyToServer(): Promise<{ stations: number; mixes: number }> {
  const streams = new Set((await listStations()).map((s) => s.stream_url))
  const links = new Set((await listMixes()).map((m) => m.url))
  const stations = stationStore.get().filter((s) => !streams.has(s.stream_url))
  const mixes = mixStore.get().filter((m) => !links.has(m.url))
  for (const { picture, ...s } of stations) {
    const added = await addStation(s)
    if (picture) await setStationImage(added.id, picture.slice(picture.indexOf(',') + 1))
  }
  for (const m of mixes) await addMix(m)
  return { stations: stations.length, mixes: mixes.length }
}

export function CopyOffer() {
  const qc = useQueryClient()
  const local = useLocal()
  const answered = copyAnswered.use()
  const stations = stationStore.use().length
  const mixes = mixStore.use().length
  const copy = useMutation({
    mutationFn: copyToServer,
    onSuccess: (n) => {
      copyAnswered.set(true)
      toast.success(`Copied ${plural(n.stations, 'station')} and ${plural(n.mixes, 'mix', 'mixes')}`)
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['radio'] })
      void qc.invalidateQueries({ queryKey: ['mixes'] })
    },
  })
  if (local || answered || !(stations || mixes)) return null
  return (
    <Dialog open onOpenChange={(o) => !o && !copy.isPending && copyAnswered.set(true)}>
      <DialogContent>
        <DialogTitle>Bring Your Stations and Mixes?</DialogTitle>
        <DialogDescription>
          This device has {plural(stations, 'station')} and {plural(mixes, 'mix', 'mixes')} from before you
          connected a server. Krill can copy them to your profile. The ones already there are left out.
        </DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => copyAnswered.set(true)} disabled={copy.isPending}>
            Not now
          </Button>
          <Button onClick={() => copy.mutate()} disabled={copy.isPending}>
            {copy.isPending ? 'Copying…' : 'Copy them'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
