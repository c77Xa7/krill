import { Check } from 'lucide-react'
import { useState, type CSSProperties } from 'react'

import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PRESETS, accentForeground, hexToHsl, hslToHex, isHex, type Hsl } from '@/lib/theme'
import { cn } from '@/lib/utils'

const SLIDERS: { key: keyof Hsl; label: string; max: number }[] = [
  { key: 'h', label: 'Hue', max: 360 },
  { key: 's', label: 'Saturation', max: 100 },
  { key: 'l', label: 'Lightness', max: 100 },
]
const track = (key: keyof Hsl, { h, s, l }: Hsl) =>
  key === 'h'
    ? `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360].map((d) => `hsl(${d} 100% 50%)`).join(', ')})`
    : key === 's'
      ? `linear-gradient(to right, hsl(${h} 0% ${l}%), hsl(${h} 100% ${l}%))`
      : `linear-gradient(to right, #000, hsl(${h} ${s}% 50%), #fff)`

/** Krill's colour picker: the colour in a circle, which opens the presets, sliders and hex value
 * in a popover (a bottom sheet on phones). Every colour in the app is picked with it. */
export function ColorPicker({
  label,
  value,
  onChange,
  className,
}: {
  label: string
  /** #RRGGBB */
  value: string
  onChange: (hex: string) => void
  className?: string
}) {
  // The sliders keep their own place: a grey has no hue and black no saturation to read back.
  const [hsl, setHsl] = useState(() => hexToHsl(value))
  const [draft, setDraft] = useState(value)
  const [last, setLast] = useState(value)
  if (value !== last) {
    setLast(value)
    setDraft(value)
    if (hslToHex(hsl).toLowerCase() !== value.toLowerCase()) setHsl(hexToHsl(value))
  }
  function slide(key: keyof Hsl, n: number) {
    const next = { ...hsl, [key]: n }
    setHsl(next)
    onChange(hslToHex(next))
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            "relative size-8 shrink-0 cursor-pointer rounded-full border-2 border-outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0px,calc((100%_-_44px)/2))] pointer-coarse:after:content-['']",
            className,
          )}
          style={{ background: value }}
        />
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="flex w-72 flex-col gap-4">
        <div role="radiogroup" aria-label="Preset colours" className="flex flex-wrap gap-2">
          {PRESETS.map((p) => {
            const on = p.hex.toLowerCase() === value.toLowerCase()
            return (
              <button
                key={p.name}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={p.name}
                title={p.name}
                onClick={() => onChange(p.hex)}
                className="flex size-9 items-center justify-center rounded-full border-2 border-outline"
                style={{ background: p.hex, color: accentForeground(p.hex) }}
              >
                {on && <Check className="size-4" aria-hidden="true" />}
              </button>
            )
          })}
        </div>
        {SLIDERS.map(({ key, label: name, max }) => (
          <label key={key} className="flex flex-col gap-1.5 text-[13px] font-semibold">
            {name}
            <input
              type="range"
              min={0}
              max={max}
              value={hsl[key]}
              onChange={(e) => slide(key, Number(e.target.value))}
              className="krill-range krill-range-lg h-5 w-full"
              style={{ background: track(key, hsl) } as CSSProperties}
            />
          </label>
        ))}
        <label className="flex items-center justify-between gap-3 text-[13px] font-semibold">
          Hex
          <Input
            value={draft}
            onChange={(e) => {
              const v = e.target.value.trim()
              setDraft(v)
              if (isHex(v)) onChange(v.toUpperCase())
            }}
            aria-invalid={!isHex(draft) || undefined}
            className="w-32 font-mono uppercase"
            maxLength={7}
            spellCheck={false}
          />
        </label>
      </PopoverContent>
    </Popover>
  )
}
