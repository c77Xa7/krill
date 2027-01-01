/** Exclusive output in the Windows app (decision 242, exclusive.ts). */
import { useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import { Select } from '@/components/ui/select'
import { kHz } from '@/features/player/bit-perfect'
import { exclusiveDevice, exclusiveOutput, outputs } from '@/features/player/exclusive'

export function ExclusiveSetting() {
  const device = exclusiveDevice.use()
  const output = exclusiveOutput.use()
  const on = device !== null
  const list = useQuery({ queryKey: ['outputs'], queryFn: outputs, enabled: on, staleTime: 0, retry: false })
  const id = useId()
  const known = list.data ?? []
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => exclusiveDevice.set(e.target.checked ? '' : null)}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Exclusive output (WASAPI)</span>
          <span className="block text-muted-foreground">
            Send music straight to the sound device, at each track’s own sample rate. Other programs are
            silent on it while music plays. The equalizer and crossfade don’t apply then. Nothing is changed
            at full volume with ReplayGain off.
          </span>
        </span>
      </label>
      {on && (
        <div className="ml-7 flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium">
            Output
          </label>
          <Select
            id={id}
            value={device}
            onChange={(e) => exclusiveDevice.set(e.target.value)}
            className="max-w-sm"
          >
            <option value="">Windows’ default output</option>
            {known.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            {device && !known.some((d) => d.id === device) && (
              <option value={device}>{list.isPending ? 'Looking for it…' : 'Not connected'}</option>
            )}
          </Select>
          <p role="status" className="text-[13px] text-muted-foreground">
            {list.isError
              ? `The outputs couldn’t be read. ${String(list.error)}`
              : output
                ? `Playing on ${output.device}: ${kHz(output.rate)}, ${output.bits}-bit${output.exact ? '' : ', fewer than the track has'}.`
                : 'The device is in use only while music plays.'}
          </p>
        </div>
      )}
    </div>
  )
}
