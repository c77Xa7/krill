import { Heart, Pause, Repeat, Shuffle, SkipBack, SkipForward } from 'lucide-react'
import { useState } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { BrowseHeader } from '@/features/browse/parts'
import { modeStyle } from '@/features/settings/appearance-section'
import { LovedToggle, RatingControl } from '@/features/tags/rating'
import { PRESETS, type ResolvedMode } from '@/lib/theme'
import { cn } from '@/lib/utils'

const SAMPLE = [
  { n: 1, title: 'Opening Lines', artist: 'Sample Artist', time: '3:41', fmt: 'FLAC', rate: '44.1k' },
  { n: 2, title: 'Second Thoughts', artist: 'Sample Artist', time: '4:05', fmt: 'FLAC', rate: '44.1k' },
  {
    n: 3,
    title: 'A Much Longer Title That Truncates Neatly',
    artist: 'Guest, Sample Artist',
    time: '5:12',
    fmt: 'MP3',
    rate: '48.0k',
  },
  { n: 4, title: 'Closing Time', artist: 'Sample Artist', time: '2:58', fmt: 'M4A', rate: '44.1k' },
]

/**
 * Every component in both modes with a choice of accents (T3.2), to check the look by eye.
 * It renders real components, not pictures of them. Nothing links here: open /styleguide.
 */
export function StyleGuidePage() {
  const [accent, setAccent] = useState<Record<ResolvedMode, string>>({ dark: '#0266FC', light: '#FF2E88' })
  return (
    <>
      <BrowseHeader title={<span className="font-bold">Style Guide</span>} />
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <p className="max-w-[70ch] text-muted-foreground">
          Every component in both modes. Pick accents to preview them; this does not change your own theme.
        </p>
        <div className="mt-6 grid gap-6 2xl:grid-cols-2">
          {(['dark', 'light'] as const).map((mode) => (
            <ModeColumn
              key={mode}
              mode={mode}
              accent={accent[mode]}
              onAccent={(hex) => setAccent({ ...accent, [mode]: hex })}
            />
          ))}
        </div>
      </div>
    </>
  )
}

function ModeColumn({
  mode,
  accent,
  onAccent,
}: {
  mode: ResolvedMode
  accent: string
  onAccent: (hex: string) => void
}) {
  const [rating, setRating] = useState<number | null>(70)
  const [loved, setLoved] = useState(true)
  return (
    <section
      aria-label={`${mode} mode`}
      className={cn(mode, 'flex flex-col gap-6 rounded-xl bg-backdrop p-4 text-foreground')}
      style={modeStyle(accent)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-2xl capitalize">
          <span className="font-bold">{mode}</span> <span className="font-light">mode</span>
        </h2>
        {PRESETS.filter((p) => !p.modes || p.modes.includes(mode)).map((p) => (
          <button
            key={p.name}
            type="button"
            title={p.name}
            aria-label={`Preview ${p.name}`}
            aria-pressed={p.hex === accent}
            onClick={() => onAccent(p.hex)}
            className={cn(
              'size-6 rounded-full border-2 border-outline',
              p.hex === accent && 'shadow-hard-sm ring-2 ring-foreground ring-offset-2 ring-offset-backdrop',
            )}
            style={{ background: p.hex }}
          />
        ))}
      </div>

      <div className="panel flex flex-col gap-4 p-4">
        <h3 className="text-[13px] font-bold tracking-wide text-muted-foreground uppercase">Type</h3>
        <p className="font-heading text-[30px] leading-tight">
          <span className="font-bold">Your</span> <span className="font-light">library</span>
        </p>
        <p>Body text in Inter, 14px on desktop. Secondary text uses the muted colour.</p>
        <p className="text-muted-foreground">Muted secondary text for details and hints.</p>
        <p className="font-mono text-[12px]">FLAC · 44.1 kHz · 16-bit · Music/Artist/Album/01 Track.flac</p>
      </div>

      <div className="panel flex flex-col gap-4 p-4">
        <h3 className="text-[13px] font-bold tracking-wide text-muted-foreground uppercase">Buttons</h3>
        <div className="flex flex-wrap gap-3">
          <Button>Primary</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="destructive">Delete</Button>
          <Button variant="link">Link</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm">Small</Button>
          <Button size="lg">Large</Button>
          <Button size="pill">Pill button</Button>
          <Button size="icon" variant="outline" aria-label="Love">
            <Heart aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="panel flex flex-col gap-4 p-4">
        <h3 className="text-[13px] font-bold tracking-wide text-muted-foreground uppercase">
          Inputs and Labels
        </h3>
        <label className="flex flex-col gap-1 font-medium">
          Album
          <Input defaultValue="Sample Album" />
        </label>
        <Input aria-label="Invalid example" aria-invalid defaultValue="Not a number" />
        <div className="flex flex-wrap items-center gap-2">
          <Badge>Accent</Badge>
          <Badge variant="outline">Outline</Badge>
          <Badge variant="outline" className="border-2 border-primary font-mono">
            TRANSCODED
          </Badge>
          <Badge variant="secondary" className="font-mono">
            ORIGINAL
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <RatingControl value={rating} onChange={setRating} />
          <LovedToggle loved={loved} onChange={setLoved} />
        </div>
        <nav aria-label={`Sample tabs, ${mode}`} className="flex gap-1">
          {['Home', 'Tracks', 'Albums'].map((t, i) => (
            <span
              key={t}
              className={cn(
                'rounded-full border-2 px-3 py-1 text-[13px] font-medium',
                i === 1
                  ? 'border-outline bg-primary font-semibold text-primary-foreground'
                  : 'border-transparent text-muted-foreground',
              )}
            >
              {t}
            </span>
          ))}
        </nav>
        <p
          role="note"
          className="rounded-lg border-2 border-outline bg-warning px-3 py-2 text-[13px] text-warning-foreground"
        >
          Warnings use the warning colour in both modes.
        </p>
      </div>

      <div className="panel overflow-hidden">
        <h3 className="p-4 pb-2 text-[13px] font-bold tracking-wide text-muted-foreground uppercase">
          Track Table
        </h3>
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b-2 border-outline text-left text-[13px] text-muted-foreground">
              <th className="w-10 px-2 py-2 text-right font-medium">#</th>
              <th className="px-2 py-2 font-semibold text-foreground">Title ↑</th>
              <th className="hidden px-2 py-2 font-medium sm:table-cell">Artist</th>
              <th className="w-16 px-2 py-2 font-medium">Format</th>
              <th className="w-14 px-2 py-2 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody>
            {SAMPLE.map((r) => (
              <tr
                key={r.n}
                aria-selected={r.n === 2}
                className={cn(
                  'border-b border-l-4 border-outline/15 border-l-transparent',
                  r.n === 2 ? 'border-l-primary bg-primary/15' : 'hover:bg-accent',
                )}
              >
                <td className="px-2 py-2 text-right font-mono text-[12px] text-muted-foreground">{r.n}</td>
                <td className="truncate px-2 py-2 font-medium">{r.title}</td>
                <td className="hidden truncate px-2 py-2 text-muted-foreground sm:table-cell">{r.artist}</td>
                <td className="px-2 py-2 font-mono text-[12px] text-muted-foreground">{r.fmt}</td>
                <td className="px-2 py-2 text-right font-mono text-[12px] text-muted-foreground">{r.time}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4">
        {['Sample Album', 'Another Record'].map((title, i) => (
          <div key={title} className="min-w-0">
            <div className="relative aspect-square rounded-sm border-2 border-outline bg-surface-raised">
              <span className="absolute top-2 right-2 rounded-full border-2 border-outline bg-primary px-2 font-mono text-[11px] font-semibold text-primary-foreground">
                {i ? 9 : 12}
              </span>
            </div>
            <p className="mt-2 truncate font-semibold">{title}</p>
            <p className="truncate text-[13px] text-muted-foreground">Sample Artist · 2024</p>
          </div>
        ))}
      </div>

      <div className="panel flex items-center gap-3 px-4 py-3">
        <div
          className="size-12 shrink-0 rounded-sm border-2 border-outline bg-surface-raised"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">Opening Lines</p>
          <p className="truncate text-[13px] text-muted-foreground">Sample Artist</p>
        </div>
        <div className="flex items-center gap-1" aria-hidden="true">
          <Shuffle className="size-4 text-muted-foreground" />
          <SkipBack className="mx-2 size-4" />
          <span className="press flex size-12 items-center justify-center rounded-full border-2 border-outline bg-primary text-primary-foreground">
            <Pause className="size-5" />
          </span>
          <SkipForward className="mx-2 size-4" />
          <Repeat className="size-4 text-muted-foreground" />
        </div>
        <Badge variant="outline" className="hidden border-2 border-primary font-mono sm:inline-flex">
          TRANSCODED
        </Badge>
      </div>

      <div className="flex gap-3">
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Open a dialog</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>Sample Dialog</DialogTitle>
            <DialogDescription>Dialogs use a 6px hard shadow and the panel surface.</DialogDescription>
            <div className="flex justify-end gap-2">
              <Button variant="outline">Cancel</Button>
              <Button>Confirm</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </section>
  )
}
