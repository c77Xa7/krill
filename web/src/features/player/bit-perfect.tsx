/** Bit-perfect output to a USB DAC in the Android app (decision 241, BitPerfect.kt). */
import { useEffect, useState } from 'react'

import { KrillPlayer, type BitPerfect } from '@/lib/platform'

export const kHz = (rate: number) => `${rate / 1000} kHz`

function state(b: BitPerfect): string {
  if (!b.device) return 'No USB DAC is connected.'
  if (b.rates.length === 0) return `This phone doesn’t offer bit-perfect output to ${b.device}.`
  if (b.playing) return `Playing on ${b.device}: ${kHz(b.playing.rate)}, ${b.playing.bits}-bit.`
  return `${b.device} takes ${b.rates.map((r) => r / 1000).join(', ')} kHz.`
}

export function BitPerfectSetting() {
  const [b, setB] = useState<BitPerfect | null>(null)
  useEffect(() => {
    // An app older than this page has neither.
    KrillPlayer.getBitPerfect().then(setB, () => undefined)
    const on = KrillPlayer.addListener('bitPerfect', setB)
    return () => void on.then((l) => l.remove()).catch(() => undefined)
  }, [])
  if (!b) return null
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={b.enabled}
          disabled={!b.supported}
          onChange={(e) => void KrillPlayer.setBitPerfect({ enabled: e.target.checked })}
          className="mt-0.5 size-4 accent-[var(--krill-accent)]"
        />
        <span>
          <span className="font-medium">Bit-perfect USB</span>
          <span className="block text-muted-foreground">
            {b.supported
              ? 'Send music to a USB DAC unchanged, at each track’s own sample rate. The equalizer, ReplayGain and crossfade don’t apply then, and other apps are silent on the DAC.'
              : 'Needs Android 14 or newer.'}
          </span>
        </span>
      </label>
      {b.supported && (
        <p className="ml-7 text-[13px] text-muted-foreground">
          <strong className="text-foreground">Turn the DAC’s own volume down first:</strong> the phone’s
          volume buttons may do nothing, and music plays at full level.
        </p>
      )}
      {b.enabled && (
        <p role="status" className="ml-7 text-[13px] text-muted-foreground">
          {state(b)}
        </p>
      )}
    </div>
  )
}
