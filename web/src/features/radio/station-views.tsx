import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ImagePlus, Pause, Pencil, Play, Search, Star, Trash2 } from 'lucide-react'

import {
  CoverGrid,
  FieldLines,
  FieldPills,
  fieldStyle,
  orderedFields,
  text,
  textLines,
  type GridDisplay,
  type GridField,
} from '@/features/browse/cover-grid'
import { fileToBase64 } from '@/features/plans/api'
import { deleteStationImage, setStationImage, updateStation, type Station } from '@/features/radio/api'
import { FavouriteButton } from '@/features/radio/collection'
import { day, pill } from '@/features/radio/mix-parts'
import { isOn, playRadio, stop, useRadio } from '@/features/radio/radio-player'
import { StationArt } from '@/features/radio/station-dialog'
import {
  ContextActions,
  MoreMenu,
  chooseImage,
  itemDialog,
  pasteAction,
  type Actions,
} from '@/features/shell/item-actions'
import { createStoredValue } from '@/lib/store'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/** Popularity among your stations, from Radio Browser's click counts (1 is the least). */
const TIERS: Record<number, [string, string]> = {
  1: ['❄️', 'Rarely played'],
  2: ['🧊', 'Quiet'],
  3: ['😐', 'Average'],
  4: ['🔥', 'Popular'],
  5: ['🌋', 'Very popular'],
}

// --- what a station shows, in the list and in the grid ----------------------------------------

export const STATION_FIELDS: GridField<Station>[] = [
  { id: 'name', label: 'Name', value: (s) => s.name },
  { id: 'country', label: 'Country', value: (s) => s.country_code ?? null },
  { id: 'codec', label: 'Codec', value: (s) => s.codec ?? null },
  { id: 'bitrate', label: 'Bitrate', value: (s) => (s.bitrate ? `${s.bitrate} kbps` : null) },
  // Two fields, so each has a colour of its own.
  { id: 'on_air', label: 'On air', value: (s) => (s.online ? 'On air' : null) },
  { id: 'off_air', label: 'Off air', value: (s) => (s.online === false ? 'Off air' : null) },
  {
    id: 'tier',
    label: 'Popularity',
    value: (s) => (s.tier ? TIERS[s.tier][0] : null),
    title: (s) => (s.tier ? TIERS[s.tier][1] : null),
  },
  {
    id: 'genres',
    label: 'Genres',
    value: (s) => s.genres?.join(', ') || null,
    tags: (s) => s.genres ?? [],
  },
  {
    id: 'favourite',
    label: 'Favourite',
    value: (s) => (s.favourite ? '★' : null),
    title: (s) => (s.favourite ? 'Favourite' : null),
  },
  { id: 'mood', label: 'Mood', value: (s) => s.mood ?? null },
  { id: 'style', label: 'Style', value: (s) => s.style ?? null },
  { id: 'language', label: 'Language', value: (s) => s.language ?? null },
  { id: 'added', label: 'Date added', value: (s) => `Added ${day(s.created_at)}` },
]
const LEAD = STATION_FIELDS[0].id
const order = STATION_FIELDS.map((f) => f.id)
const onAir = (corner: 'tl' | 'bl') => ({ ...pill(corner), color: 'accent' })

export const stationGridDisplay = createStoredValue<GridDisplay>('krill.stationGrid.v1', {
  size: 160,
  gap: 16,
  order,
  fields: {
    name: text('l', true),
    genres: text('m'),
    on_air: onAir('bl'),
    off_air: pill('bl'),
    tier: pill('tr'),
    favourite: pill('tl'),
  },
})
export const stationListDisplay = createStoredValue<GridDisplay>('krill.stationList.v1', {
  size: 160,
  gap: 16,
  order,
  fields: {
    name: text('l', true),
    country: text('s'),
    codec: text('s', false, true),
    bitrate: text('s', false, true),
    on_air: onAir('tl'),
    off_air: pill('tl'),
    tier: pill('tl'),
    genres: pill('tl'),
  },
})

// --- a station's menu -------------------------------------------------------------------------

/** The station's own image, or none: back to the one at its image address. Shown at once. */
async function saveImage(qc: QueryClient, s: Station, image: Blob | null) {
  if (image) await setStationImage(s.id, await fileToBase64(image))
  else await deleteStationImage(s.id)
  if (image) qc.setQueryData(['radio', 'image', s.id], image)
  await qc.invalidateQueries({ queryKey: ['radio', 'stations'] })
  if (image) toast.success('Picture saved.')
}

export function stationActions(
  qc: QueryClient,
  s: Station,
  on: { edit: () => void; favourite: () => void; remove: () => void },
): Actions {
  const what = `the station “${s.name}”`
  const save = (image: Blob) => saveImage(qc, s, image)
  const clear = async () => {
    // Its own image goes first; only without one is the address taken away.
    if (s.custom_image) return saveImage(qc, s, null)
    await updateStation(s.id, { ...s, image_url: null })
    await qc.invalidateQueries({ queryKey: ['radio', 'stations'] })
  }
  const has = s.custom_image || !!s.image_url
  return {
    item: [
      { label: 'Edit station…', Icon: Pencil, onSelect: on.edit },
      {
        label: s.favourite ? 'Remove from favourites' : 'Add to favourites',
        Icon: Star,
        onSelect: on.favourite,
      },
    ],
    image: [
      {
        label: 'Image search…',
        Icon: Search,
        onSelect: () =>
          itemDialog.open({
            kind: 'station-image',
            name: s.name,
            what,
            save,
            // A result is an address on the station's own site: it becomes the image address.
            saveUrl: async (url) => {
              await updateStation(s.id, { ...s, image_url: url })
              if (s.custom_image) await deleteStationImage(s.id)
              await qc.invalidateQueries({ queryKey: ['radio', 'stations'] })
              toast.success('Picture saved.')
            },
          }),
      },
      { label: has ? 'Change picture…' : 'Add picture…', Icon: ImagePlus, onSelect: () => chooseImage(save) },
      pasteAction(what, (_, image) => save(image)),
      ...(has
        ? [
            {
              label: 'Remove picture',
              Icon: Trash2,
              onSelect: () => void clear().catch((e: Error) => toast.error(e.message)),
            },
          ]
        : []),
    ],
    delete: [{ label: 'Delete…', Icon: Trash2, onSelect: on.remove }],
  }
}

// --- the views --------------------------------------------------------------------------------

type ViewProps = {
  stations: Station[]
  onEdit: (s: Station) => void
  onFavourite: (s: Station) => void
  onRemove: (s: Station) => void
}

function useStationView({ onEdit, onFavourite, onRemove }: ViewProps) {
  const qc = useQueryClient()
  const now = useRadio()
  return {
    now,
    toggle: (s: Station) => (isOn(now, s.id) ? stop() : void playRadio(s)),
    press: (s: Station) => `${isOn(now, s.id) ? 'Stop' : 'Play'} ${s.name}`,
    actions: (s: Station) => () =>
      stationActions(qc, s, {
        edit: () => onEdit(s),
        favourite: () => onFavourite(s),
        remove: () => onRemove(s),
      }),
  }
}

/** The play or stop sign over a station's picture, on hover and focus. */
function Overlay({ on }: { on: boolean }) {
  return (
    <span className="absolute inset-0 flex items-center justify-center rounded-sm bg-black/45 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
      {on ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
    </span>
  )
}

/** Square logos in the Albums grid, with the fields the user chose on and under them. */
export function StationGrid(props: ViewProps) {
  const { now, toggle, press, actions } = useStationView(props)
  return (
    <CoverGrid
      items={props.stations}
      fields={STATION_FIELDS}
      store={stationGridDisplay}
      label="Stations"
      press={press}
      onOpen={toggle}
      actions={(s) => actions(s)()}
      picture={(s, _size, className) => (
        <span className="relative block">
          <StationArt
            url={s.image_url}
            storedFor={s.custom_image ? s.id : null}
            className={cn(
              'aspect-square w-full text-3xl',
              className,
              now.station?.id === s.id && 'ring-4 ring-[var(--krill-accent)]',
            )}
          />
          <Overlay on={isOn(now, s.id)} />
        </span>
      )}
    />
  )
}

/** Cards with the logo at the left: text lines and pills beside it, tags (genres) below. */
export function StationList(props: ViewProps) {
  const { now, toggle, press, actions } = useStationView(props)
  const d = stationListDisplay.use()
  const shown = orderedFields(d, STATION_FIELDS).map((field) => ({
    field,
    style: fieldStyle(d, field.id, field.id === LEAD),
  }))
  const pills = shown.filter((f) => f.style.place === 'pill')
  return (
    <ul aria-label="Stations" className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
      {props.stations.map((s) => {
        const current = now.station?.id === s.id
        const beside = pills.filter((f) => !f.field.tags && f.field.value(s))
        return (
          <ContextActions key={s.id} actions={actions(s)}>
            <li
              className={cn(
                'relative flex cursor-pointer flex-col gap-2 rounded-lg border-2 border-outline bg-surface-raised p-3',
                current && 'bg-accent',
              )}
            >
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => toggle(s)}
                  aria-label={press(s)}
                  // Its ::after covers the whole card: a click anywhere but the card's own
                  // buttons plays or stops the station.
                  className="group shrink-0 rounded-sm after:absolute after:inset-0 after:rounded-md after:content-['']"
                >
                  <span className="relative block">
                    <StationArt
                      url={s.image_url}
                      storedFor={s.custom_image ? s.id : null}
                      className="size-16"
                    />
                    <Overlay on={isOn(now, s.id)} />
                  </span>
                </button>
                <div className="min-w-0 flex-1" title={s.name}>
                  <FieldLines lines={textLines(shown, s)} lead={LEAD} />
                  {beside.length > 0 && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-1">
                      {beside.map((f) => (
                        <FieldPills key={f.field.id} {...f} item={s} size={d.pill} />
                      ))}
                    </div>
                  )}
                </div>
                <div className="relative z-10 flex flex-col items-center">
                  <FavouriteButton
                    on={s.favourite ?? false}
                    name={s.name}
                    onToggle={() => props.onFavourite(s)}
                  />
                  <MoreMenu variant="ghost" label={`More for ${s.name}`} actions={actions(s)} />
                </div>
              </div>
              {pills
                .filter((f) => f.field.tags?.(s).length)
                .map((f) => (
                  <div
                    key={f.field.id}
                    role="group"
                    aria-label={f.field.label}
                    className="flex flex-wrap gap-1"
                  >
                    <FieldPills {...f} item={s} size={d.pill} />
                  </div>
                ))}
              {current && now.title && (
                <p className="truncate text-[12px]" title={now.title}>
                  <span className="sr-only">Now playing: </span>
                  {now.title}
                </p>
              )}
            </li>
          </ContextActions>
        )
      })}
    </ul>
  )
}
