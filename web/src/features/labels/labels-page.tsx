import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Star } from 'lucide-react'
import { useState } from 'react'
import { useParams } from 'react-router'

import { AlbumGrid, CoverGrid, text, type GridDisplay, type GridField } from '@/features/browse/cover-grid'
import { BrowseHeader, ItemHead, LoadMore, Notice } from '@/features/browse/parts'
import { GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { listLabels, type Label } from '@/features/labels/api'
import { useLabelFavourites } from '@/features/labels/favourites'
import { FavouriteButton } from '@/features/radio/collection'
import { queryAlbums, type FilterGroup } from '@/features/library/api'
import { plural } from '@/features/library/format'
import { NamedPicture, pictureKey } from '@/features/pictures/picture'
import { PictureMenu, albumsActions, pictureActions, picturesActions } from '@/features/shell/item-actions'
import { PhoneSelectionBar, SelectionBar } from '@/features/plans/selection-bar'
import { useFirstPageOnLeave } from '@/lib/infinite'
import { useMultiSelect } from '@/lib/multi-select'
import { createStoredValue } from '@/lib/store'

const href = (name: string) => `/labels/${encodeURIComponent(name)}`

/** A label's picture in a rounded square, or its initials when it has none. */
export function LabelPicture({ label, className }: { label: Label; className?: string }) {
  return <NamedPicture kind="label" name={label.name} has={label.has_image} className={className} />
}

type LabelItem = Label & { id: number }
type LabelSort = 'name' | 'favourite' | 'album_count' | 'track_count'
const BATCH = 60

const LABEL_FIELDS: GridField<LabelItem>[] = [
  { id: 'name', label: 'Name', value: (l) => l.name },
  { id: 'album_count', label: 'Albums', value: (l) => plural(l.album_count, 'album') },
  { id: 'track_count', label: 'Tracks', value: (l) => plural(l.track_count, 'track') },
]
const labelDisplay = createStoredValue<GridDisplay>('krill.labelGrid.v1', {
  size: 150,
  gap: 16,
  order: LABEL_FIELDS.map((f) => f.id),
  fields: { name: text('l', true), album_count: text('m'), track_count: { ...text('m'), place: 'off' } },
})
const sortStore = createStoredValue<{ field: LabelSort; desc: boolean }>('krill.labelSort', {
  field: 'name',
  desc: false,
})
const SORTS: { id: LabelSort; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'album_count', label: 'Albums' },
  { id: 'track_count', label: 'Tracks' },
  { id: 'favourite', label: 'Favourites first' },
]
const onlyFavourites = createStoredValue('krill.labelFavourites', false)

/** Labels in the chosen order (name A to Z, by album or track count with ties by name, or by name
 * with the favourites on top), each with an id for the grid. */
export function sortLabels(
  labels: Label[],
  field: LabelSort,
  desc: boolean,
  isFavourite: (name: string) => boolean = () => false,
): LabelItem[] {
  const dir = desc ? -1 : 1
  const byName = (a: Label, b: Label) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  return labels
    .map((l, i) => ({ ...l, id: i }))
    .sort((a, b) => {
      if (field === 'name') return dir * byName(a, b)
      if (field === 'favourite')
        return Number(isFavourite(b.name)) - Number(isFavourite(a.name)) || dir * byName(a, b)
      return dir * (a[field] - b[field]) || byName(a, b)
    })
}

/** Every record label on the library's tracks (the "label" tag), in the shared cover grid. */
export function LabelsPage() {
  const labels = useQuery({ queryKey: ['labels'], queryFn: listLabels })
  const sort = sortStore.use()
  const [search, setSearch] = useState('')
  const s = search.trim().toLowerCase()
  const favourites = useLabelFavourites()
  const only = onlyFavourites.use()
  const shown = sortLabels(
    (labels.data ?? []).filter(
      (l) => (!s || l.name.toLowerCase().includes(s)) && (!only || favourites.has(l.name)),
    ),
    sort.field,
    sort.desc,
    favourites.has,
  )
  // Draw a batch at a time, more as the grid nears the view, like the paged tabs: drawing all of
  // a large library's labels at once (1,500 tiles) is what made this tab slow. Search and sort
  // still cover every label; a new search or order starts again from the first batch.
  const [limit, setLimit] = useState(BATCH)
  const [key, setKey] = useState({ s, sort, only })
  if (key.s !== s || key.sort !== sort || key.only !== only) {
    setKey({ s, sort, only })
    setLimit(BATCH)
  }
  const qc = useQueryClient()
  const { selected, click, hold, clear } = useMultiSelect()
  // A label's id is its place in the list, so a changed list starts without a selection.
  const [list, setList] = useState(labels.data)
  if (list !== labels.data) {
    setList(labels.data)
    clear()
  }
  const drawn = shown.slice(0, limit)
  const ids = drawn.map((l) => l.id)
  const chosen = drawn.filter((l) => selected.has(l.id))
  /** The favourite item for a menu: it adds unless every one of them is in already. */
  const favouriteItem = (names: string[]) => {
    const on = names.every(favourites.has)
    return {
      label: on ? 'Remove from favourites' : 'Add to favourites',
      Icon: Star,
      onSelect: () => void favourites.set(names, !on),
    }
  }
  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Labels</span>}
        favourites={{ on: only, onToggle: () => onlyFavourites.set(!only) }}
        search={{ value: search, onChange: setSearch, label: 'Search labels' }}
        grid={
          <GridFieldsButton
            store={labelDisplay}
            fields={LABEL_FIELDS}
            label="Grid options"
            what="label"
            sizeLabel="Label picture size"
          />
        }
        sort={
          <SortButton
            fields={SORTS}
            field={sort.field}
            desc={sort.desc}
            onChange={(field, desc) => sortStore.set({ field, desc })}
            what="labels"
          />
        }
      />
      {chosen.length > 0 && (
        <PhoneSelectionBar
          count={plural(chosen.length, 'label')}
          actions={() => ({
            ...picturesActions(
              qc,
              'label',
              chosen.map((l) => ({ name: l.name, has: l.has_image })),
            ),
            item: [favouriteItem(chosen.map((l) => l.name))],
          })}
          onClear={clear}
        />
      )}
      {labels.isPending ? (
        <Notice title="Loading labels…" />
      ) : labels.isError ? (
        <Notice title="Couldn’t load labels">{labels.error.message}</Notice>
      ) : labels.data.length === 0 ? (
        <Notice title="No labels yet">
          Labels come from the Label tag of your tracks. Add one with Batch edit on an album.
        </Notice>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {shown.length === 0 && (
            <p className="text-muted-foreground">
              {s
                ? `No label matches “${search}”.`
                : 'No favourite labels yet: add one from its menu or page.'}
            </p>
          )}
          <CoverGrid
            items={drawn}
            selected={selected}
            onItemClick={(i, e) => click(ids, i, e)}
            onHold={(i) => hold(ids, i)}
            fields={LABEL_FIELDS}
            store={labelDisplay}
            label="Labels"
            href={(l) => href(l.name)}
            actions={(l) => ({
              ...pictureActions(qc, 'label', l.name, l.has_image),
              item: [favouriteItem([l.name])],
            })}
            picture={(l, _size, className) => (
              <span className="relative block">
                <LabelPicture label={l} className={className} />
                {favourites.has(l.name) && (
                  <span className="absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full border-2 border-outline bg-surface">
                    <Star className="size-3 fill-current text-primary" role="img" aria-label="Favourite" />
                  </span>
                )}
              </span>
            )}
          />
          {shown.length > limit && <LoadMore next={() => setLimit((n) => n + BATCH)} loading={false} />}
        </div>
      )}
    </>
  )
}

/** One label: its picture (which the user can change) and its albums. */
export function LabelPage() {
  const name = useParams().label ?? ''
  const favourites = useLabelFavourites()
  const labels = useQuery({ queryKey: ['labels'], queryFn: listLabels })
  const label = labels.data?.find((l) => pictureKey(l.name) === pictureKey(name))
  const filter: FilterGroup = {
    op: 'and',
    rules: [{ field: 'tag:label', op: 'eq', value: name.trim(), values: null }],
  }
  const queryKey = ['albums', 'query', 'label', name]
  useFirstPageOnLeave(queryKey)
  const albums = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => queryAlbums({ sort: 'year', desc: false, filter }, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  const items = albums.data?.pages.flatMap((p) => p.items) ?? []
  const { selected, click, hold, clear } = useMultiSelect()
  const ids = items.map((a) => a.id)
  const chosen = ids.filter((id) => selected.has(id))

  const shownName = label?.name ?? name
  const head = (
    <ItemHead
      picture={
        <LabelPicture
          label={label ?? { name, album_count: 0, track_count: 0, has_image: false }}
          className="shadow-hard"
        />
      }
      name={shownName}
      detail={label && `${plural(label.album_count, 'album')} · ${plural(label.track_count, 'track')}`}
    >
      <PictureMenu kind="label" name={shownName} has={label?.has_image ?? false} />
      <FavouriteButton
        variant="outline"
        on={favourites.has(shownName)}
        name={shownName}
        onToggle={() => void favourites.set([shownName], !favourites.has(shownName))}
      />
    </ItemHead>
  )

  return (
    <>
      <BrowseHeader title={<span className="font-bold">{shownName}</span>} />
      {chosen.length > 0 && (
        <SelectionBar
          target={{ album_ids: chosen }}
          count={plural(chosen.length, 'album')}
          label={plural(chosen.length, 'selected album')}
          actions={() => albumsActions(items.filter((a) => selected.has(a.id)))}
          onClear={clear}
        />
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto p-6"
        onKeyDown={(e) => e.key === 'Escape' && selected.size > 0 && clear()}
      >
        {/* Always the grid, so the picture stays the same element when the albums arrive. */}
        <AlbumGrid
          albums={items}
          selected={selected}
          onItemClick={(i, e) => click(ids, i, e)}
          onHold={(i) => hold(ids, i)}
          lead={head}
        />
        {albums.isPending ? (
          <p className="mt-3 text-muted-foreground">Loading albums…</p>
        ) : albums.isError ? (
          <p className="mt-3 text-destructive">{albums.error.message}</p>
        ) : items.length === 0 ? (
          <p className="mt-3 text-muted-foreground">No albums carry this label.</p>
        ) : (
          albums.hasNextPage && <LoadMore next={albums.fetchNextPage} loading={albums.isFetchingNextPage} />
        )}
      </div>
    </>
  )
}
