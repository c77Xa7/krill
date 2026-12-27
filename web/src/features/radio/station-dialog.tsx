import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Search } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Select } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  addStation,
  fetchStationImage,
  searchRadioBrowser,
  updateStation,
  type BrowserStation,
  type Station,
  type StationIn,
} from '@/features/radio/api'
import { FormRow, GenresInput, TermInput } from '@/features/radio/fields'
import { StationMap } from '@/features/radio/station-map'
import { cn } from '@/lib/utils'

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return [localZone]
  }
})()

export const emptyStation = (): StationIn => ({
  name: '',
  stream_url: '',
  genres: [],
  favourite: false,
  always_live: false,
})

function fromBrowser(b: BrowserStation): StationIn {
  return {
    name: b.name,
    stream_url: b.stream_url,
    homepage: b.homepage,
    image_url: b.image_url,
    country_code: b.country_code,
    language: b.language,
    latitude: b.latitude,
    longitude: b.longitude,
    bitrate: b.bitrate,
    codec: b.codec,
    radio_browser_uuid: b.uuid,
    click_count: b.click_count,
    // Radio Browser's tags are often messy: they are a starting point you can edit.
    genres: b.tags.slice(0, 3),
    favourite: false,
    always_live: false,
  }
}

/** Add a station (search Radio Browser or type its address) or edit one. */
export function StationDialog({
  open,
  onOpenChange,
  station,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  station?: Station
}) {
  const [draft, setDraft] = useState<StationIn | null>(null)
  const editing = station != null
  const close = () => {
    setDraft(null)
    onOpenChange(false)
  }
  const form = draft ?? (editing ? { ...station } : null)
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <div>
          <DialogTitle>{editing ? 'Edit Station' : 'Add a Station'}</DialogTitle>
          <DialogDescription className="mt-1">
            {editing
              ? 'Krill plays it through your server, which also reads what is on air.'
              : 'Search Radio Browser, or type the address of the stream yourself.'}
          </DialogDescription>
        </div>
        {form ? (
          <StationForm
            initial={form}
            id={station?.id}
            storedLogo={station?.custom_image ? station.id : null}
            onDone={close}
            onBack={editing ? undefined : () => setDraft(null)}
          />
        ) : (
          <BrowserSearch onPick={(s) => setDraft(s)} />
        )}
      </DialogContent>
    </Dialog>
  )
}

function BrowserSearch({ onPick }: { onPick: (s: StationIn) => void }) {
  const [by, setBy] = useState<'name' | 'tag'>('name')
  const [text, setText] = useState('')
  const [q, setQ] = useState<{ name?: string; tag?: string } | null>(null)
  const results = useQuery({
    queryKey: ['radio-browser', q],
    queryFn: () => searchRadioBrowser(q ?? {}),
    enabled: q != null,
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (text.trim()) setQ({ [by]: text.trim() })
  }
  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Search by"
          options={[
            { value: 'name', label: 'Name' },
            { value: 'tag', label: 'Genre tag' },
          ]}
          value={by}
          onChange={setBy}
        />
        <Input
          aria-label="Search Radio Browser"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={by === 'name' ? 'Station name' : 'e.g. jazz'}
          className="min-w-40 flex-1"
        />
        <Button type="submit">
          <Search aria-hidden="true" /> Search
        </Button>
      </form>
      <Button variant="outline" className="self-start" onClick={() => onPick(emptyStation())}>
        <Plus aria-hidden="true" /> Enter a stream address instead
      </Button>
      {results.isFetching && <p className="text-muted-foreground">Searching…</p>}
      {results.isError && <p className="text-destructive">{results.error.message}</p>}
      {results.data?.length === 0 && <p className="text-muted-foreground">No stations found.</p>}
      <ul aria-label="Search results" className="flex flex-col gap-1.5">
        {results.data?.map((r) => (
          <li
            key={r.uuid}
            className="flex items-center gap-3 rounded-lg border-2 border-outline bg-surface-raised p-2"
          >
            <StationArt url={r.image_url} className="size-10" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{r.name}</p>
              <p className="truncate text-[12px] text-muted-foreground">
                {[
                  r.country_code,
                  r.codec,
                  r.bitrate ? `${r.bitrate} kbps` : null,
                  r.tags.slice(0, 3).join(', '),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onPick(fromBrowser(r))}
              aria-label={`Add ${r.name}`}
            >
              Add
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A station's or mix's image. `storedFor` is the ID of a station whose image Krill stores
 * (custom_image); that one is shown instead of `url` once loaded. */
export function StationArt({
  url,
  storedFor,
  className,
}: {
  url?: string | null
  storedFor?: number | null
  className?: string
}) {
  const [broken, setBroken] = useState(false)
  const stored = useQuery({
    queryKey: ['radio', 'image', storedFor],
    queryFn: ({ signal }) => fetchStationImage(storedFor as number, signal),
    enabled: storedFor != null,
    staleTime: Infinity,
    retry: false,
  })
  const blobUrl = useMemo(() => (stored.data ? URL.createObjectURL(stored.data) : null), [stored.data])
  useEffect(() => () => void (blobUrl && URL.revokeObjectURL(blobUrl)), [blobUrl])
  if (blobUrl) url = blobUrl
  return url && !broken ? (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={cn('shrink-0 rounded-sm border-2 border-outline bg-surface object-cover', className)}
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center rounded-sm border-2 border-outline bg-surface-raised font-heading text-muted-foreground',
        className,
      )}
    >
      ((·))
    </span>
  )
}

function StationForm({
  initial,
  id,
  storedLogo,
  onDone,
  onBack,
}: {
  initial: StationIn
  id?: number
  /** The station's ID when Krill stores its logo. */
  storedLogo: number | null
  onDone: () => void
  onBack?: () => void
}) {
  const qc = useQueryClient()
  const [s, setS] = useState<StationIn>({ ...initial, time_zone: initial.time_zone ?? localZone })
  const set = (patch: Partial<StationIn>) => setS((cur) => ({ ...cur, ...patch }))
  const save = useMutation({
    mutationFn: () => {
      const hours = s.always_live || (s.live_from && s.live_to)
      const body = { ...s, time_zone: hours ? s.time_zone : null }
      return id == null ? addStation(body) : updateStation(id, body)
    },
    onSuccess: async (saved) => {
      toast.success(id == null ? `Added ${saved.name}` : `Saved ${saved.name}`)
      await qc.invalidateQueries({ queryKey: ['radio'] })
      await qc.invalidateQueries({ queryKey: ['vocab'] })
      onDone()
    },
    onError: (e) => toast.error(e.message),
  })
  const text = (k: keyof StationIn) => ({
    value: (s[k] as string | null | undefined) ?? '',
    onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value || null }),
  })
  const coord = (k: 'latitude' | 'longitude') => ({
    value: s[k] ?? '',
    onChange: (e: { target: { value: string } }) =>
      set({ [k]: e.target.value === '' ? null : Number(e.target.value) }),
  })
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormRow label="Name">
          <Input required value={s.name} onChange={(e) => set({ name: e.target.value })} />
        </FormRow>
        <FormRow label="Stream address" hint="An Icecast or Shoutcast stream, or a .pls or .m3u link">
          <Input required type="url" {...text('stream_url')} />
        </FormRow>
        <FormRow label="Image address">
          <Input type="url" {...text('image_url')} />
        </FormRow>
        <FormRow label="Website">
          <Input type="url" {...text('homepage')} />
        </FormRow>
        <FormRow label="Country code">
          <Input maxLength={2} placeholder="GB" {...text('country_code')} />
        </FormRow>
        <FormRow label="Language">
          <Input {...text('language')} />
        </FormRow>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-medium">Location</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormRow label="Latitude">
            <Input type="number" step="any" min={-90} max={90} placeholder="51.5074" {...coord('latitude')} />
          </FormRow>
          <FormRow label="Longitude">
            <Input
              type="number"
              step="any"
              min={-180}
              max={180}
              placeholder="-0.1278"
              {...coord('longitude')}
            />
          </FormRow>
        </div>
        <StationMap
          label="Pick the station’s location"
          className="h-56"
          points={
            s.latitude != null && s.longitude != null
              ? [
                  {
                    id: 0,
                    name: s.name || 'This station',
                    lat: s.latitude,
                    lng: s.longitude,
                    logo: (
                      <StationArt
                        url={initial.image_url}
                        storedFor={storedLogo}
                        className="size-full rounded-full border-0 text-[10px]"
                      />
                    ),
                    current: true,
                  },
                ]
              : []
          }
          onPick={(latitude, longitude) => set({ latitude, longitude })}
        />
        <p className="text-[12px] text-muted-foreground">
          Click the map to set it. The station shows there on the Radio map.
        </p>
      </fieldset>
      <GenresInput value={s.genres ?? []} onChange={(genres) => set({ genres })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TermInput kind="mood" label="Mood" value={s.mood} onChange={(mood) => set({ mood })} />
        <TermInput kind="style" label="Style" value={s.style} onChange={(style) => set({ style })} />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-medium">Broadcast Hours</legend>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={s.always_live ?? false}
            onChange={(e) => set({ always_live: e.target.checked })}
          />
          On air around the clock
        </label>
        {!s.always_live && (
          <div className="grid gap-3 sm:grid-cols-3">
            <FormRow label="From">
              <Input type="time" {...text('live_from')} />
            </FormRow>
            <FormRow label="To">
              <Input type="time" {...text('live_to')} />
            </FormRow>
            <FormRow label="Time zone">
              <Select
                aria-label="Time zone"
                value={s.time_zone ?? localZone}
                onChange={(e) => set({ time_zone: e.target.value })}
              >
                {ZONES.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </Select>
            </FormRow>
          </div>
        )}
        <p className="text-[12px] text-muted-foreground">
          Leave empty if you don’t know. Outside its hours a station shows as off air.
        </p>
      </fieldset>
      <FormRow label="Description">
        <Textarea rows={2} {...text('description')} />
      </FormRow>
      <label className="flex items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          checked={s.favourite ?? false}
          onChange={(e) => set({ favourite: e.target.checked })}
        />
        Favourite
      </label>
      <div className="flex justify-end gap-2">
        {onBack && (
          <Button type="button" variant="ghost" onClick={onBack}>
            Back to search
          </Button>
        )}
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : id == null ? 'Add station' : 'Save'}
        </Button>
      </div>
    </form>
  )
}
