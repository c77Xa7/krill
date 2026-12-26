import { Speaker } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { castDevices, pickDevice, pickerOpen, lastSearch } from '@/features/player/cast-desktop'

/** The Windows app's device picker; a browser and Android bring their own. */
export function CastPicker() {
  const open = pickerOpen.use()
  const devices = castDevices.use()
  const search = lastSearch.use()
  return (
    <Dialog open={open} onOpenChange={pickerOpen.set}>
      <DialogContent className="max-w-sm">
        <DialogTitle>Cast to a Device</DialogTitle>
        <DialogDescription role="status">
          {devices.length
            ? 'Music plays there until you stop casting.'
            : !search
              ? 'Searching…'
              : 'No Chromecast found yet, still searching. It must be on the same network as this PC.'}
        </DialogDescription>
        {!devices.length && search && (
          <p className="font-mono text-[12px] break-words text-muted-foreground select-text">
            {typeof search === 'string'
              ? search
              : `From ${search.from.join(', ') || 'no network'}. Windows ${search.windows}, answers ${search.answers}, open ports ${search.open ?? 'not tried'}.`}
          </p>
        )}
        <ul className="-m-1.5 grid gap-2 overflow-y-auto p-1.5">
          {devices.map((d) => (
            <li key={d.id}>
              <Button
                variant="outline"
                className="h-auto w-full justify-start gap-3 py-2.5 text-left"
                onClick={() => pickDevice.get()(d)}
              >
                <Speaker className="size-5 shrink-0" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{d.name}</span>
                  <span className="block truncate text-[13px] font-normal text-muted-foreground">
                    {d.model}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
