import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutGrid, List, Map as MapIcon, Plus } from 'lucide-react'
import { useState } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { BrowseHeader, Notice } from '@/features/browse/parts'
import { deleteStation, listStations, updateStation, type Station } from '@/features/radio/api'
import { GridFieldsButton } from '@/features/browse/view-controls'
import { collectionTools, matches, noFilter, type Filter } from '@/features/radio/collection'
import type { ListField } from '@/features/radio/filter'
import { isOn, playRadio, radio, stop, useRadio } from '@/features/radio/radio-player'
import { StationArt, StationDialog } from '@/features/radio/station-dialog'
import { StationMap } from '@/features/radio/station-map'
import {
  STATION_FIELDS,
  StationGrid,
  StationList,
  stationGridDisplay,
  stationListDisplay,
} from '@/features/radio/station-views'
import { createStoredValue } from '@/lib/store'
import { plural } from '@/features/library/format'
import { cn } from '@/lib/utils'
import { useSearchParamText } from '@/features/shell/page-toolbar'

// 'cards' is the list: what it was called before there was a grid.
const viewStore = createStoredValue<'cards' | 'grid' | 'map'>('krill.radioView', 'cards')

const STATION_FILTERS: ListField<Station>[] = [
  { id: 'name', label: 'Name', kind: 'text', value: (s) => s.name },
  { id: 'genre', label: 'Genre', kind: 'text', value: (s) => s.genres },
  { id: 'mood', label: 'Mood', kind: 'text', value: (s) => s.mood },
  { id: 'style', label: 'Style', kind: 'text', value: (s) => s.style },
  { id: 'country', label: 'Country (two letters)', kind: 'text', value: (s) => s.country_code },
  { id: 'language', label: 'Language', kind: 'text', value: (s) => s.language },
  { id: 'description', label: 'Description', kind: 'text', value: (s) => s.description },
  { id: 'online', label: 'On air', kind: 'bool', value: (s) => s.online },
  { id: 'favourite', label: 'Favourite', kind: 'bool', value: (s) => s.favourite },
  { id: 'tier', label: 'Popularity (1–5)', kind: 'number', value: (s) => s.tier },
  { id: 'codec', label: 'Codec', kind: 'text', value: (s) => s.codec },
  { id: 'bitrate', label: 'Bitrate (kbps)', kind: 'number', value: (s) => s.bitrate },
  { id: 'added', label: 'Added', kind: 'date', value: (s) => s.created_at },
]

function useStationMutations() {
  const qc = useQueryClient()
  const done = () => qc.invalidateQueries({ queryKey: ['radio'] })
  const favourite = useMutation({
    mutationFn: (s: Station) => updateStation(s.id, { ...s, favourite: !s.favourite }),
    onSuccess: done,
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: async (s: Station) => {
      if (!confirm(`Delete the station “${s.name}”?`)) return false
      if (radio.get().station?.id === s.id) stop()
      await deleteStation(s.id)
      return true
    },
    onSuccess: (deleted) => deleted && done(),
    onError: (e) => toast.error(e.message),
  })
  return { favourite, remove }
}

export function RadioPage() {
  const stations = useQuery({ queryKey: ['radio', 'stations'], queryFn: listStations })
  const [filter, setFilter] = useState<Filter>(noFilter)
  useSearchParamText((text) => setFilter({ ...noFilter, text }))
  const [dialog, setDialog] = useState<{ station?: Station } | null>(null)
  const { favourite, remove } = useStationMutations()
  const now = useRadio()
  const view = viewStore.use()
  const View = view === 'grid' ? StationGrid : StationList
  const on = {
    onEdit: (station: Station) => setDialog({ station }),
    onFavourite: (s: Station) => favourite.mutate(s),
    onRemove: (s: Station) => remove.mutate(s),
  }
  const shown = stations.data?.filter((s) =>
    matches(
      filter,
      STATION_FILTERS,
      s,
      s.name,
      s.country_code,
      s.language,
      s.mood,
      s.style,
      s.description,
      ...(s.genres ?? []),
    ),
  )
  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Radio</span>}
        {...collectionTools({
          label: 'Stations',
          filter,
          onChange: setFilter,
          fields: STATION_FILTERS,
          add: (
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Add station"
              title="Add station"
              onClick={() => setDialog({})}
            >
              <Plus aria-hidden="true" />
            </Button>
          ),
        })}
        switcher={
          <Segmented
            label="View"
            size="sm"
            phoneIcons
            options={[
              { value: 'cards', label: 'List', icon: <List aria-hidden="true" /> },
              { value: 'grid', label: 'Grid', icon: <LayoutGrid aria-hidden="true" /> },
              { value: 'map', label: 'Map', icon: <MapIcon aria-hidden="true" /> },
            ]}
            value={view}
            onChange={(v) => viewStore.set(v)}
          />
        }
        grid={
          view === 'map' ? undefined : (
            <GridFieldsButton
              key={view}
              list={view === 'cards'}
              store={view === 'cards' ? stationListDisplay : stationGridDisplay}
              fields={STATION_FIELDS}
              label={view === 'cards' ? 'List options' : 'Grid options'}
              what="station"
              sizeLabel="Logo size"
            />
          )
        }
      />
      <div className={cn('min-h-0 flex-1 overflow-y-auto px-6 py-6', view === 'map' && 'flex flex-col')}>
        {stations.isPending && <Notice title="Loading…" />}
        {stations.isError && <Notice title="Couldn’t load stations">{stations.error.message}</Notice>}
        {stations.data?.length === 0 && (
          <Notice title="No stations yet">
            Add one from Radio Browser’s directory, or with the address of its stream.
          </Notice>
        )}
        {stations.data?.length !== 0 && shown?.length === 0 && <Notice title="Nothing matches" />}
        {view === 'map' && shown && shown.length > 0 && (
          // The map alone, filling the page: stations without a location are only counted.
          <div className="flex min-h-64 flex-1 flex-col gap-2">
            <StationMap
              label="Stations on a map"
              className="min-h-0 flex-1"
              points={shown.flatMap((s) =>
                s.latitude != null && s.longitude != null
                  ? [
                      {
                        id: s.id,
                        name: s.name,
                        lat: s.latitude,
                        lng: s.longitude,
                        logo: (
                          <StationArt
                            url={s.image_url}
                            storedFor={s.custom_image ? s.id : null}
                            className="size-full rounded-full border-0 text-[10px]"
                          />
                        ),
                        current: now.station?.id === s.id,
                      },
                    ]
                  : [],
              )}
              onSelect={(id) => {
                const s = shown.find((x) => x.id === id)
                if (s) void (isOn(now, id) ? stop() : playRadio(s))
              }}
            />
            <p className="text-[12px] text-muted-foreground">
              Click a logo to play or stop its station.{' '}
              {(() => {
                const missing = shown.filter((s) => s.latitude == null || s.longitude == null).length
                return missing
                  ? `${plural(missing, 'station')} without a location (edit a station to set one) not shown.`
                  : ''
              })()}
            </p>
          </div>
        )}
        {view !== 'map' && shown && <View stations={shown} {...on} />}
      </div>
      {dialog && <StationDialog open onOpenChange={(o) => !o && setDialog(null)} station={dialog.station} />}
    </>
  )
}
