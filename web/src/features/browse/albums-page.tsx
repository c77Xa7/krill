import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { ALBUM_FIELDS, AlbumGrid, albumDisplay } from '@/features/browse/cover-grid'
import { BrowseHeader, LoadMore, Notice } from '@/features/browse/parts'
import { FilterButton, GridFieldsButton, SortButton } from '@/features/browse/view-controls'
import { useAlbumDownloaded, useDownloadedOnly } from '@/features/downloads/filter'
import { queryAlbums, type AlbumSortField, type FilterGroup } from '@/features/library/api'
import { useIssuesOnly } from '@/features/library/flags'
import { plural } from '@/features/library/format'
import { SelectionBar } from '@/features/plans/selection-bar'
import { cleanGroup, withText } from '@/features/tracks/filter-builder'
import { albumsActions, mergeAlbums } from '@/features/shell/item-actions'
import { useDebounced } from '@/features/shell/page-toolbar'
import { useFirstPageOnLeave } from '@/lib/infinite'
import { useMultiSelect } from '@/lib/multi-select'
import { createStoredValue } from '@/lib/store'
import { toast } from '@/lib/toast'

// v2: newest first by default (the first version started at album artist).
const sortStore = createStoredValue<{ field: AlbumSortField; desc: boolean }>('krill.albumQuerySort.v2', {
  field: 'added',
  desc: true,
})
const filterStore = createStoredValue<FilterGroup>('krill.albumFilter', { op: 'and', rules: [] })
const SORTS: { id: AlbumSortField; label: string }[] = [
  { id: 'album_artist', label: 'Album artist' },
  { id: 'title', label: 'Title' },
  { id: 'year', label: 'Year' },
  { id: 'genre', label: 'Genre' },
  { id: 'label', label: 'Label' },
  { id: 'format', label: 'Format' },
  { id: 'track_count', label: 'Tracks' },
  { id: 'disc_count', label: 'Discs' },
  { id: 'duration', label: 'Length' },
  { id: 'added', label: 'Date added' },
]

export function AlbumsPage() {
  const sort = sortStore.use()
  const group = filterStore.use()
  const [search, setSearch] = useState('')
  const only = useDownloadedOnly('albums')
  const downloaded = useAlbumDownloaded()
  const flagged = useIssuesOnly('albums')
  const filter = flagged.add(
    only.add(withText(cleanGroup(group), useDebounced(search.trim()), ['album', 'album_artist', 'artist'])),
  )
  const queryKey = ['albums', 'query', sort, filter]
  useFirstPageOnLeave(queryKey)
  const albums = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      queryAlbums({ sort: sort.field, desc: sort.desc, filter }, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })
  const found = albums.data?.pages.flatMap((p) => p.items) ?? []
  // Downloads only means whole albums, the ones with a tick, not an album with one track here.
  const items = only.on ? found.filter(downloaded) : found
  const none = items.length === 0 && !albums.hasNextPage
  const { selected, click, hold, all, clear } = useMultiSelect()
  const ids = items.map((a) => a.id)
  const chosen = ids.filter((id) => selected.has(id))
  const shownKey = JSON.stringify(queryKey)
  const latestKey = useRef(shownKey)
  useEffect(() => void (latestKey.current = shownKey))
  /** Every album the filters match, those on pages not loaded yet too. */
  async function selectAll() {
    let page: Pick<typeof albums, 'data' | 'hasNextPage' | 'error'> = albums
    while (page.hasNextPage && !page.error) {
      page = await albums.fetchNextPage()
      if (latestKey.current !== shownKey) return // other filters now
    }
    if (page.error) return void toast.error(`Couldn’t select them all: ${page.error.message}`)
    const every = page.data?.pages.flatMap((p) => p.items) ?? []
    all((only.on ? every.filter(downloaded) : every).map((a) => a.id))
  }

  return (
    <>
      <BrowseHeader
        title={<span className="font-bold">Albums</span>}
        search={{ value: search, onChange: setSearch, label: 'Search albums' }}
        grid={
          <GridFieldsButton
            store={albumDisplay}
            fields={ALBUM_FIELDS}
            label="Grid options"
            what="album"
            sizeLabel="Album art size"
            issues
          />
        }
        filter={
          <FilterButton
            group={group}
            onChange={filterStore.set}
            what="albums"
            downloaded={only}
            issues={flagged}
          />
        }
        sort={
          <SortButton
            fields={SORTS}
            field={sort.field}
            desc={sort.desc}
            // Another field starts in its own usual order: newest first, or A to Z.
            onChange={(field, desc) =>
              sortStore.set({ field, desc: field === sort.field ? desc : field === 'added' })
            }
            what="albums"
          />
        }
      />
      {chosen.length > 0 && (
        <SelectionBar
          target={{ album_ids: chosen }}
          count={plural(chosen.length, 'album')}
          label={plural(chosen.length, 'selected album')}
          actions={() => albumsActions(items.filter((a) => selected.has(a.id)))}
          onMerge={chosen.length > 1 ? () => mergeAlbums(chosen) : undefined}
          onAll={chosen.length < ids.length || albums.hasNextPage ? () => void selectAll() : undefined}
          onClear={clear}
        />
      )}
      {albums.isPending ? (
        <Notice title="Loading albums…" />
      ) : albums.isError ? (
        <Notice title="Couldn’t load albums">{albums.error.message}</Notice>
      ) : none && filter ? (
        <Notice title="No albums match this filter" />
      ) : none ? (
        <Notice title="Nothing indexed yet">
          Add a library folder and run a scan in{' '}
          <Link to="/settings" className="font-semibold underline">
            Settings
          </Link>
          . Krill only reads your files.
        </Notice>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto p-6"
          onKeyDown={(e) => e.key === 'Escape' && selected.size > 0 && clear()}
        >
          <AlbumGrid
            albums={items}
            selected={selected}
            onItemClick={(i, e) => click(ids, i, e)}
            onHold={(i) => hold(ids, i)}
          />
          {albums.hasNextPage && <LoadMore next={albums.fetchNextPage} loading={albums.isFetchingNextPage} />}
        </div>
      )}
    </>
  )
}
