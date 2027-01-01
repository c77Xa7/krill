import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useParams } from 'react-router'

import { ArtistAbout } from '@/features/browse/artist-about'
import { ARTIST_FIELDS, AlbumGrid, CoverGrid, artistDisplay, initials } from '@/features/browse/cover-grid'
import { BrowseHeader, ItemHead, LoadMore, Notice } from '@/features/browse/parts'
import { FilterButton, GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { Cover } from '@/features/library/cover'
import { useDownloadedOnly } from '@/features/downloads/filter'
import { getArtist, queryArtists, type ArtistSortField, type FilterGroup } from '@/features/library/api'
import { useIssuesOnly } from '@/features/library/flags'
import { plural } from '@/features/library/format'
import { cleanGroup, withText } from '@/features/tracks/filter-builder'
import { useDebounced } from '@/lib/debounced'
import { NamedPicture } from '@/features/pictures/picture'
import { PhoneSelectionBar, SelectionBar } from '@/features/plans/selection-bar'
import { PictureMenu, albumsActions, pictureActions, picturesActions } from '@/features/shell/item-actions'
import { useFirstPageOnLeave } from '@/lib/infinite'
import { useMultiSelect } from '@/lib/multi-select'
import { createStoredValue } from '@/lib/store'

const sortStore = createStoredValue<{ field: ArtistSortField; desc: boolean }>('krill.artistSort', {
  field: 'name',
  desc: false,
})
const filterStore = createStoredValue<FilterGroup>('krill.artistFilter', { op: 'and', rules: [] })
const SORTS: { id: ArtistSortField; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'album_count', label: 'Albums' },
  { id: 'track_count', label: 'Tracks' },
]

export function ArtistsPage() {
  const sort = sortStore.use()
  const group = filterStore.use()
  const [search, setSearch] = useState('')
  const only = useDownloadedOnly('artists')
  const flagged = useIssuesOnly('artists')
  const filter = flagged.add(
    only.add(withText(cleanGroup(group), useDebounced(search.trim()), ['artist', 'album_artist'])),
  )
  const queryKey = ['artists', 'query', sort, filter]
  useFirstPageOnLeave(queryKey)
  const artists = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      queryArtists({ sort: sort.field, desc: sort.desc, filter }, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  const items = artists.data?.pages.flatMap((p) => p.items) ?? []
  const qc = useQueryClient()
  const { selected, click, hold, clear } = useMultiSelect()
  const ids = items.map((a) => a.id)
  const chosen = items.filter((a) => selected.has(a.id))
  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Artists</span>}
        search={{ value: search, onChange: setSearch, label: 'Search artists' }}
        grid={
          <GridFieldsButton
            store={artistDisplay}
            fields={ARTIST_FIELDS}
            label="Grid options"
            what="artist"
            sizeLabel="Artist picture size"
          />
        }
        filter={
          <FilterButton
            group={group}
            onChange={filterStore.set}
            what="artists"
            downloaded={only}
            issues={flagged}
          />
        }
        sort={
          <SortButton
            fields={SORTS}
            field={sort.field}
            desc={sort.desc}
            onChange={(field, desc) => sortStore.set({ field, desc })}
            what="artists"
          />
        }
      />
      {chosen.length > 0 && (
        <PhoneSelectionBar
          count={plural(chosen.length, 'artist')}
          actions={() =>
            picturesActions(
              qc,
              'artist',
              chosen.map((a) => ({ name: a.name, has: a.has_picture })),
            )
          }
          onClear={clear}
        />
      )}
      {artists.isPending ? (
        <Notice title="Loading artists…" />
      ) : artists.isError ? (
        <Notice title="Couldn’t load artists">{artists.error.message}</Notice>
      ) : items.length === 0 && filter ? (
        <Notice title="No artists match this filter" />
      ) : items.length === 0 ? (
        <Notice title="No artists yet">Artists appear after the first scan.</Notice>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <CoverGrid
            items={items}
            selected={selected}
            onItemClick={(i, e) => click(ids, i, e)}
            onHold={(i) => hold(ids, i)}
            fields={ARTIST_FIELDS}
            store={artistDisplay}
            label="Artists"
            href={(a) => `/artists/${a.id}`}
            actions={(a) => pictureActions(qc, 'artist', a.name, a.has_picture, a.id)}
            round
            picture={(a, size, className) =>
              a.has_picture ? (
                <NamedPicture
                  kind="artist"
                  name={a.name}
                  has
                  className={className}
                  initialsClassName="font-heading text-[length:calc(var(--grid-size)*0.28)]"
                />
              ) : (
                <Cover
                  kind="album"
                  id={a.art_album_id ?? null}
                  size={size}
                  className={className}
                  fallback={<Initials name={a.name} />}
                />
              )
            }
          />
          {artists.hasNextPage && (
            <LoadMore next={artists.fetchNextPage} loading={artists.isFetchingNextPage} />
          )}
        </div>
      )}
    </>
  )
}

export function ArtistPage() {
  const id = Number(useParams().artistId)
  const artist = useQuery({
    queryKey: ['artist', id],
    queryFn: () => getArtist(id),
    enabled: Number.isInteger(id),
  })
  const { selected, click, hold, clear } = useMultiSelect()
  if (artist.isPending) return <Notice title="Loading…" />
  if (artist.isError) return <Notice title="Couldn’t load this artist">{artist.error.message}</Notice>
  const a = artist.data
  // One selection over both grids.
  const albums = [...a.albums, ...a.appears_on]
  const ids = albums.map((x) => x.id)
  const chosen = albums.filter((x) => selected.has(x.id))
  const head = (
    <ItemHead
      picture={
        a.has_picture ? (
          <NamedPicture kind="artist" name={a.name} has className="shadow-hard" />
        ) : (
          <Cover
            kind="album"
            id={a.art_album_id ?? null}
            size={256}
            className="rounded-full shadow-hard [--grid-size:10rem]"
            fallback={<Initials name={a.name} />}
          />
        )
      }
      name={a.name}
      detail={`${plural(a.album_count, 'album')} · ${plural(a.track_count, 'track')}`}
    >
      <PictureMenu kind="artist" name={a.name} has={a.has_picture} artistId={a.id} />
    </ItemHead>
  )
  return (
    <>
      <BrowseHeader title={<span className="font-bold">{a.name}</span>} />
      {chosen.length > 0 && (
        <SelectionBar
          target={{ album_ids: chosen.map((x) => x.id) }}
          count={plural(chosen.length, 'album')}
          label={plural(chosen.length, 'selected album')}
          actions={() => albumsActions(chosen)}
          onClear={clear}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {a.albums.length > 0 ? (
          <section aria-labelledby="artist-albums">
            <h2 id="artist-albums" className="sr-only">
              Albums
            </h2>
            <AlbumGrid
              albums={a.albums}
              lead={head}
              selected={selected}
              onItemClick={(i, e) => click(ids, i, e)}
              onHold={(i) => hold(ids, i)}
            />
          </section>
        ) : (
          head
        )}
        {a.appears_on.length > 0 && (
          <section className="mt-8">
            <h2 className="mb-4 text-lg font-bold">Appears On</h2>
            <AlbumGrid
              albums={a.appears_on}
              selected={selected}
              onItemClick={(i, e) => click(ids, a.albums.length + i, e)}
              onHold={(i) => hold(ids, a.albums.length + i)}
            />
          </section>
        )}
        <ArtistAbout key={a.id} id={a.id} />
      </div>
    </>
  )
}

/** An artist without a picture shows their initials. */
function Initials({ name }: { name: string }) {
  return (
    <span
      className="absolute inset-0 flex items-center justify-center font-heading text-[length:calc(var(--grid-size)*0.28)] font-bold text-muted-foreground"
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  )
}
