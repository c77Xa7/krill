import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  Brackets,
  ClipboardPaste,
  Combine,
  CornerUpRight,
  Disc3,
  Download,
  Ellipsis,
  ExternalLink,
  FileAudio,
  FolderOpen,
  FolderTree,
  Globe,
  Hash,
  Image,
  ImagePlus,
  InfinityIcon,
  Info,
  ListOrdered,
  ListPlus,
  Pencil,
  PencilLine,
  Search,
  Share2,
  Sparkles,
  Split,
  Star,
  Tag,
  Tags,
  User,
  UserCheck,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { Fragment, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from '@/lib/toast'

import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/menu'
import { playSimilar } from '@/features/player/auto-dj'
import { AutoDjDialog } from '@/features/player/auto-dj-dialog'
import { downloadActions } from '@/features/downloads/actions'
import { getTrack, queryArtists, waitForJob } from '@/features/library/api'
import { plural } from '@/features/library/format'
import {
  deletePicture,
  findPictures,
  googleQuery,
  webSearches,
  setPicture,
  type PictureKind,
} from '@/features/pictures/api'
import { createArtPlan, fileToBase64, type BatchOp, type Target } from '@/features/plans/api'
import { applyInBackground } from '@/features/plans/apply-toast'
import { FindTagsDialog } from '@/features/plans/find-tags-dialog'
import { planDialog } from '@/features/plans/store'
import { addToPlaylist } from '@/features/playlists/add-dialog'
import { PasteImageDialog } from '@/features/pictures/paste-image-dialog'
import { ImageSearchDialog } from '@/features/pictures/picture'
import { shareActions } from '@/features/share/actions'
import { useHold } from '@/lib/hold'
import { isOwner, mayDelete, mayEdit } from '@/lib/profile'
import { RateDialog, type RateTarget } from '@/features/tags/rate-dialog'
import { TagEditorDialog } from '@/features/tags/tag-editor-dialog'
import { TrackInfoDialog } from '@/features/tags/track-info-dialog'

/** The parent menus every album, track, artist and label menu shows. `item` holds an item's own
 * actions (Open, Save…), always shown as they are, above the parents. */
export type ActionGroup =
  | 'item'
  | 'playlist'
  | 'similar'
  | 'info'
  | 'goto'
  | 'rate'
  | 'tags'
  | 'image'
  | 'search'
  | 'share'
  | 'copy'
  | 'organise'
  | 'convert'
  | 'download'
  | 'delete'
/** The menu from top to bottom, with a line between the sections: keep, look around, change, take
 * away, and Delete by itself. */
const SECTIONS: { id: ActionGroup; label: string; Icon: LucideIcon }[][] = [
  [{ id: 'item', label: '', Icon: Ellipsis }],
  [
    { id: 'playlist', label: 'Add to playlist', Icon: ListPlus },
    { id: 'similar', label: 'Play similar', Icon: InfinityIcon },
    { id: 'rate', label: 'Rate', Icon: Star },
  ],
  [
    { id: 'goto', label: 'Go to', Icon: CornerUpRight },
    { id: 'info', label: 'More info', Icon: Info },
    { id: 'search', label: 'Search', Icon: Search },
  ],
  [
    { id: 'tags', label: 'Edit tags', Icon: Tags },
    { id: 'image', label: 'Edit image', Icon: Image },
    { id: 'organise', label: 'Organise', Icon: FolderTree },
    { id: 'convert', label: 'Convert', Icon: FileAudio },
  ],
  [
    { id: 'share', label: 'Share', Icon: Share2 }, // album share links (docs/share-links.md)
    { id: 'copy', label: 'Share', Icon: Share2 }, // a playlist's lists and chart
    { id: 'download', label: 'Download', Icon: Download },
  ],
  [{ id: 'delete', label: 'Delete', Icon: Trash2 }],
]

export type Action = {
  label: string
  Icon: LucideIcon
  onSelect?: () => void
  href?: string
  disabled?: boolean
  /** In a side menu: a line above it. */
  line?: boolean
}
export type Actions = Partial<Record<ActionGroup, Action[]>>

/** Without what this profile may not do (decision 192). */
const allowed = (a: Actions): Actions => ({
  ...a,
  ...(!mayEdit() && { tags: [], image: [], organise: [], convert: [] }),
  ...(!mayDelete() && { delete: [] }),
  ...(!isOwner() && { share: [] }),
})

/** The grouped actions as parent items with their children in a side menu, for a right-click
 * menu (`as="context"`) or a (…) button's menu. */
export function ActionMenuItems({ actions, as }: { actions: Actions; as: 'context' | 'dropdown' }) {
  const [Sub, Trigger, Content, Item, Line] =
    as === 'context'
      ? [ContextMenuSub, ContextMenuSubTrigger, ContextMenuSubContent, ContextMenuItem, ContextMenuSeparator]
      : [
          DropdownMenuSub,
          DropdownMenuSubTrigger,
          DropdownMenuSubContent,
          DropdownMenuItem,
          DropdownMenuSeparator,
        ]
  const item = (a: Action) =>
    a.href ? (
      <Item key={a.label} asChild disabled={a.disabled}>
        <a href={a.href} target="_blank" rel="noreferrer noopener">
          <a.Icon aria-hidden="true" /> {a.label}
        </a>
      </Item>
    ) : (
      <Item key={a.label} disabled={a.disabled} onSelect={a.onSelect}>
        <a.Icon aria-hidden="true" /> {a.label}
      </Item>
    )
  // A group with one action shows that action itself, without a parent to open.
  const group = ({ id, label, Icon }: (typeof SECTIONS)[number][number]) => {
    const list = actions[id] ?? []
    if (id === 'item') return list.map(item)
    if (list.length === 1) return item(list[0])
    return (
      <Sub key={id}>
        <Trigger>
          <Icon aria-hidden="true" /> {label}
        </Trigger>
        <Content>
          {list.map((a) => (
            <Fragment key={a.label}>
              {a.line && <Line />}
              {item(a)}
            </Fragment>
          ))}
        </Content>
      </Sub>
    )
  }
  return SECTIONS.map((s) => s.filter((g) => actions[g.id]?.length))
    .filter((s) => s.length)
    .map((s, i) => (
      <Fragment key={s[0].id}>
        {i > 0 && <Line />}
        {s.map(group)}
      </Fragment>
    ))
}

// --- dialogs the actions open that are not plans -----------------------------------------

type ItemDialog =
  | { kind: 'find-tags'; albumId: number; artist: string; title: string; trackCount: number }
  | { kind: 'image-search'; target: 'album'; albumId: number; query: string; what: string }
  | { kind: 'image-search'; target: PictureKind; name: string; what: string }
  | {
      kind: 'station-image'
      name: string
      what: string
      save: (image: Blob) => Promise<void>
      saveUrl: (url: string) => Promise<void>
    }
  | { kind: 'tag-editor'; trackId: number }
  | { kind: 'track-info'; trackId: number }
  | { kind: 'rate'; target: RateTarget }
  | { kind: 'auto-dj' }
  | { kind: 'paste-image'; what: string; save: (qc: QueryClient, image: Blob) => Promise<void> }
  | null

let current: ItemDialog = null
const listeners = new Set<() => void>()
export const itemDialog = {
  open(d: ItemDialog) {
    current = d
    listeners.forEach((l) => l())
  },
  close: () => itemDialog.open(null),
  use: () =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      () => current,
      () => null,
    ),
}

/** Mounted once in the app shell, like the plan dialogs. */
export function ItemDialogs() {
  const d = itemDialog.use()
  const qc = useQueryClient()
  const onOpenChange = (open: boolean) => !open && itemDialog.close()
  if (d?.kind === 'find-tags')
    return (
      <FindTagsDialog
        key={d.albumId}
        open
        onOpenChange={onOpenChange}
        albumId={d.albumId}
        artist={d.artist}
        title={d.title}
        trackCount={d.trackCount}
      />
    )
  if (d?.kind === 'tag-editor') return <TagEditorDialog trackId={d.trackId} onClose={itemDialog.close} />
  if (d?.kind === 'track-info') return <TrackInfoDialog trackId={d.trackId} onClose={itemDialog.close} />
  if (d?.kind === 'rate') return <RateDialog target={d.target} onClose={itemDialog.close} />
  if (d?.kind === 'auto-dj') return <AutoDjDialog onClose={itemDialog.close} />
  if (d?.kind === 'paste-image')
    return <PasteImageDialog what={d.what} save={(image) => d.save(qc, image)} onClose={itemDialog.close} />
  if (d?.kind === 'station-image')
    return (
      <ImageSearchDialog
        kind="station"
        initialQuery={d.name}
        googleText={`${d.name} radio station logo`}
        what={d.what}
        onOpenChange={onOpenChange}
        onPick={d.save}
        onPickUrl={d.saveUrl}
      />
    )
  if (d?.kind === 'image-search')
    return d.target === 'album' ? (
      <ImageSearchDialog
        kind="album"
        initialQuery={d.query}
        what={d.what}
        onOpenChange={onOpenChange}
        onPick={(image) => setCover(qc, { album_ids: [d.albumId] }, d.what, image)}
      />
    ) : (
      <ImageSearchDialog
        kind={d.target}
        initialQuery={d.name}
        what={d.what}
        onOpenChange={onOpenChange}
        onPick={async (image) => {
          await savePicture(qc, d.target, d.name, image)
          toast.success('Picture saved.')
        }}
      />
    )
  return null
}

// --- pictures of artists and labels ------------------------------------------------------

export async function refreshPictures(qc: QueryClient, kind: PictureKind) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['picture', kind] }),
    qc.invalidateQueries({ queryKey: kind === 'label' ? ['labels'] : ['artists'] }),
    kind === 'artist' && qc.invalidateQueries({ queryKey: ['artist'] }),
  ])
}

/** A new cover for the target's tracks (and their folders), applied at once with the toast: the
 * user picked the image (decision 129). */
async function setCover(qc: QueryClient, target: Target, what: string, image: Blob) {
  const name = image.type === 'image/png' ? 'cover.png' : 'cover.jpg'
  const plan = await createArtPlan(target, 'upload', await fileToBase64(image), name)
  void applyInBackground(qc, plan.id, `Cover for ${what}`)
}

export const pasteAction = (what: string, save: (qc: QueryClient, image: Blob) => Promise<void>): Action => ({
  label: 'Paste image',
  Icon: ClipboardPaste,
  onSelect: () => itemDialog.open({ kind: 'paste-image', what, save }),
})

async function savePicture(qc: QueryClient, kind: PictureKind, name: string, image: Blob) {
  await setPicture(kind, name, await fileToBase64(image))
  await refreshPictures(qc, kind)
}

/** Look for pictures as a job (for these names, or for every one without a picture), then say how
 * many were found. */
export async function findPicturesNow(qc: QueryClient, kind: PictureKind, names: string[] | null) {
  try {
    const job = await waitForJob((await findPictures(kind, names)).id, 600)
    const r = job.result as { total?: number; found?: number; note?: string | null } | null
    await refreshPictures(qc, kind)
    const found = r?.found ?? 0
    if (r?.note) toast.message(r.note)
    if (!r?.total) toast.message(`Every ${kind} already has a picture.`)
    else toast.success(found ? `Found ${found} of ${r.total} pictures.` : 'No pictures found.')
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** The device's file chooser for a JPEG or PNG. */
export function chooseImage(save: (image: File) => Promise<unknown>) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/jpeg,image/png'
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) save(f).catch((e: Error) => toast.error(e.message))
  }
  input.click()
}

// --- the actions of each kind of item ----------------------------------------------------

const TEXT_OP: BatchOp = {
  op: 'text',
  field: 'title',
  mode: 'after',
  delimiter: ' - ',
  instance: 1,
  case_sensitive: true,
}
const STRIP_OP: BatchOp = { op: 'strip_number', field: 'title', hash: false }
const ALBUM_ARTIST_OP: BatchOp = { op: 'copy', field: 'artist', to: 'albumartist' }
const SPLIT_OP: BatchOp = { op: 'split', field: 'title', to: 'artist', delimiter: ' - ', first: 'to' }

const searchActions = (...item: Parameters<typeof webSearches>): Action[] =>
  webSearches(...item).map((s) => ({ ...s, Icon: ExternalLink }))

const rateAction = (target: RateTarget): Action => ({
  label: 'Rate…',
  Icon: Star,
  onSelect: () => itemDialog.open({ kind: 'rate', target }),
})

const similarAction = (...from: Parameters<typeof playSimilar>): Action => ({
  label: 'Play similar',
  Icon: InfinityIcon,
  onSelect: () => playSimilar(...from),
})

const playlistAction = (target: Target, label: string): Action => ({
  label: 'Add to playlist…',
  Icon: ListPlus,
  onSelect: () => addToPlaylist.open(target, label),
})

/** Actions on a target: Add to playlist, and the plans: tags (batch edit and its title helpers), organise, convert, delete. */
function planActions(target: Target, label: string, cover = true): Actions {
  const open = (kind: 'batch' | 'organise' | 'art' | 'convert' | 'delete', ops?: BatchOp[]) => () =>
    kind === 'batch'
      ? planDialog.open({ kind, target, label, ops })
      : planDialog.open({ kind, target, label })
  return {
    playlist: [playlistAction(target, label)],
    tags: [
      { label: 'Batch edit…', Icon: PencilLine, onSelect: open('batch') },
      {
        label: 'Artist as album artist…',
        Icon: UserCheck,
        onSelect: open('batch', [ALBUM_ARTIST_OP]),
        line: true,
      },
      { label: 'Remove track numbers from titles…', Icon: Hash, onSelect: open('batch', [STRIP_OP]) },
      { label: 'Text before or after…', Icon: Brackets, onSelect: open('batch', [TEXT_OP]) },
      { label: 'Split artist from title…', Icon: Split, onSelect: open('batch', [SPLIT_OP]) },
    ],
    image: cover
      ? [
          { label: 'Cover art…', Icon: Image, onSelect: open('art') },
          pasteAction(label, (qc, image) => setCover(qc, target, label, image)),
        ]
      : [],
    organise: [{ label: 'Organise files…', Icon: FolderTree, onSelect: open('organise') }],
    convert: [{ label: 'Convert…', Icon: FileAudio, onSelect: open('convert') }],
    delete: [{ label: 'Delete…', Icon: Trash2, onSelect: open('delete') }],
  }
}

export function albumActions(a: {
  id: number
  title: string
  album_artist?: string | null
  track_count: number
}): Actions {
  const label = `“${a.title}”, ${plural(a.track_count, 'track')}`
  const base = planActions({ album_ids: [a.id] }, label)
  const query = googleQuery('album', a.title, a.album_artist)
  const [batch, ...cleanUps] = base.tags ?? []
  return allowed({
    ...base,
    similar: [similarAction({ label: `tracks like “${a.title}”`, album_id: a.id })],
    rate: [rateAction({ kind: 'album', id: a.id, title: a.title })],
    download: downloadActions(
      a.title,
      { album_ids: [a.id] },
      { kind: 'album', id: a.id, title: a.title, subtitle: a.album_artist },
    ),
    tags: [
      {
        label: 'Edit album…',
        Icon: Pencil,
        onSelect: () => planDialog.open({ kind: 'album', albumIds: [a.id], label: `“${a.title}”` }),
      },
      batch,
      {
        label: 'Find tags online…',
        Icon: Globe,
        onSelect: () =>
          itemDialog.open({
            kind: 'find-tags',
            albumId: a.id,
            artist: a.album_artist ?? '',
            title: a.title,
            trackCount: a.track_count,
          }),
      },
      ...cleanUps,
      {
        label: 'Renumber tracks…',
        Icon: ListOrdered,
        onSelect: () => planDialog.open({ kind: 'renumber', albumId: a.id, label: `“${a.title}”` }),
      },
    ],
    image: [
      ...(base.image ?? []),
      {
        label: 'Image search…',
        Icon: Search,
        onSelect: () =>
          itemDialog.open({
            kind: 'image-search',
            target: 'album',
            albumId: a.id,
            query,
            what: `“${a.title}”`,
          }),
      },
    ],
    search: searchActions('album', a.title, a.album_artist),
    ...shareActions(a), // album share links (docs/share-links.md)
  })
}

/** The editor over several albums at once, to give them the tags that make them one. */
export const mergeAlbums = (albumIds: number[]) =>
  planDialog.open({ kind: 'album', albumIds, label: plural(albumIds.length, 'album') })

/** The menu of several albums picked together: what makes sense for all of them at once. */
export function albumsActions(albums: Parameters<typeof albumActions>[0][]): Actions {
  if (albums.length === 1) return albumActions(albums[0])
  const target = { album_ids: albums.map((a) => a.id) }
  return allowed({
    ...(mayEdit() && {
      item: [{ label: 'Merge…', Icon: Combine, onSelect: () => mergeAlbums(target.album_ids) }],
    }),
    ...planActions(target, plural(albums.length, 'selected album')),
    download: downloadActions(plural(albums.length, 'album'), target),
  })
}

type TrackItem = {
  title?: string | null
  file_name?: string
  artist?: string | null
  artists?: string[]
  album_id?: number | null
  folder_id?: string
}

/** A track's artist, album and label pages. Rows carry neither the artist's id nor the label:
 * those two are looked up when they are picked. */
function goToActions(id: number, row: TrackItem | null | undefined, go: (path: string) => void): Action[] {
  const find = (path: () => Promise<string | null>, none: string) => () =>
    void path()
      .then((p) => (p ? go(p) : void toast.message(none)))
      .catch((e: Error) => toast.error(e.message))
  return [
    {
      label: 'Go to artist',
      Icon: User,
      onSelect: find(async () => {
        const track = row?.artist ? row : await getTrack(id)
        const names = [track.artists?.[0], track.artist].map((n) => n?.trim().toLowerCase())
        const rule = { field: 'id', op: 'eq' as const, value: id }
        const { items } = await queryArtists({ filter: { op: 'and', rules: [rule] } })
        const artist = items.find((a) => names.includes(a.name.trim().toLowerCase()))
        return artist ? `/artists/${artist.id}` : null
      }, 'This track has no artist.'),
    },
    ...(row?.album_id
      ? [{ label: 'Go to album', Icon: Disc3, onSelect: () => go(`/albums/${row.album_id}`) }]
      : []),
    {
      label: 'Go to label',
      Icon: Tag,
      onSelect: find(async () => {
        const label = (await getTrack(id)).tags.label?.[0]
        return label ? `/labels/${encodeURIComponent(label)}` : null
      }, 'This track has no label.'),
    },
  ]
}

export function trackActions(
  ids: number[],
  row?: TrackItem | null,
  /** Opens a page of Krill (the caller's navigate). */
  go?: (path: string) => void,
): Actions {
  const one = ids.length === 1
  const base = planActions(
    { track_ids: ids },
    one ? '1 selected track' : plural(ids.length, 'selected track'),
  )
  const title = row?.title ?? ''
  return allowed({
    ...base,
    info: one
      ? [
          {
            label: 'More info',
            Icon: Info,
            onSelect: () => itemDialog.open({ kind: 'track-info', trackId: ids[0] }),
          },
        ]
      : [],
    goto: [
      ...(one && go ? goToActions(ids[0], row, go) : []),
      ...(row?.folder_id && go
        ? [
            {
              label: 'Show in folder',
              Icon: FolderOpen,
              onSelect: () => go(`/folders?f=${encodeURIComponent(row.folder_id ?? '')}`),
            },
          ]
        : []),
    ],
    similar: one
      ? [similarAction({ label: `tracks like “${title || row?.file_name || 'this one'}”`, track_ids: ids })]
      : [],
    rate: one ? [rateAction({ kind: 'track', id: ids[0], title: title || row?.file_name || 'Track' })] : [],
    download: ids.length
      ? downloadActions(one ? title || 'Track' : plural(ids.length, 'track'), { track_ids: ids })
      : [],
    tags: [
      ...(one
        ? [
            {
              label: 'Edit tags…',
              Icon: Pencil,
              onSelect: () => itemDialog.open({ kind: 'tag-editor', trackId: ids[0] }),
            },
          ]
        : []),
      ...(base.tags ?? []),
    ],
    search: title ? searchActions('track', title, row?.artist) : [],
  })
}

/** Artists' own albums (album artist) or labels' tracks, for the plan actions. */
const pictureTarget = (kind: PictureKind, ...names: string[]): Target => ({
  query: {
    filter: {
      op: 'and',
      rules: [
        {
          field: kind === 'label' ? 'tag:label' : 'album_artist',
          op: 'in',
          value: null,
          values: names,
        },
      ],
    },
  },
})

/** What goes in a playlist: for artists also their tracks on other artists' albums. */
const picturePlaylist = (kind: PictureKind, label: string, ...names: string[]): Action[] => {
  const target = pictureTarget(kind, ...names)
  if (kind === 'label') return [playlistAction(target, label)]
  const rules = ['album_artist', 'tag:artist'].map((field) => ({
    field,
    op: 'in' as const,
    value: null,
    values: names,
  }))
  return [playlistAction({ query: { filter: { op: 'or', rules } } }, label)]
}

/** The menu of several artists or labels picked together. */
export function picturesActions(
  qc: QueryClient,
  kind: PictureKind,
  items: { name: string; has: boolean }[],
): Actions {
  if (items.length === 1) return pictureActions(qc, kind, items[0].name, items[0].has)
  const names = items.map((i) => i.name)
  const target = pictureTarget(kind, ...names)
  return allowed({
    ...planActions(target, plural(names.length, `selected ${kind}`), false),
    playlist: picturePlaylist(kind, plural(names.length, `selected ${kind}`), ...names),
    download: downloadActions(plural(names.length, kind), target),
    image: [
      { label: 'Find pictures', Icon: Sparkles, onSelect: () => void findPicturesNow(qc, kind, names) },
    ],
  })
}

export function pictureActions(
  qc: QueryClient,
  kind: PictureKind,
  name: string,
  has: boolean,
  /** The artist's ID, to play similar tracks. */
  artistId?: number,
): Actions {
  const what = kind === 'label' ? `the label “${name}”` : `the artist “${name}”`
  const base = planActions(
    pictureTarget(kind, name),
    kind === 'label' ? `the label “${name}”` : `${name}’s albums`,
    false,
  )
  return allowed({
    ...base,
    playlist: picturePlaylist(kind, what, name),
    similar: artistId ? [similarAction({ label: `${name} and the like`, artist_id: artistId })] : [],
    download: downloadActions(name, pictureTarget(kind, name)),
    image: [
      { label: 'Find picture', Icon: Sparkles, onSelect: () => void findPicturesNow(qc, kind, [name]) },
      {
        label: 'Image search…',
        Icon: Search,
        onSelect: () => itemDialog.open({ kind: 'image-search', target: kind, name, what }),
      },
      {
        label: has ? 'Change picture…' : 'Add picture…',
        Icon: ImagePlus,
        onSelect: () => chooseImage((image) => savePicture(qc, kind, name, image)),
      },
      pasteAction(what, async (_, image) => {
        await savePicture(qc, kind, name, image)
        toast.success('Picture saved.')
      }),
      ...(has
        ? [
            {
              label: 'Remove picture',
              Icon: Trash2,
              onSelect: () =>
                void deletePicture(kind, name)
                  .then(() => refreshPictures(qc, kind))
                  .catch((e: Error) => toast.error(e.message)),
            },
          ]
        : []),
    ],
    search: searchActions(kind, name),
  })
}

// --- the menus -----------------------------------------------------------------------------

/** A (…) button with an item's grouped actions. */
export function MoreMenu({
  label,
  actions,
  variant = 'outline',
}: {
  label: string
  actions: () => Actions
  variant?: 'outline' | 'ghost'
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size="icon-sm" aria-label={label} title="More">
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <Lazy as="dropdown" actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Right-click on `children` (one element) for an item's grouped actions. */
export function ContextActions({
  actions,
  onHold,
  children,
}: {
  actions: () => Actions
  /** Touch and hold does this (select the item) instead of opening the menu. */
  onHold?: () => void
  children: ReactNode
}) {
  const hold = useHold()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild {...(onHold && hold(onHold))}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <Lazy as="context" actions={actions} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

// Rendered only while the menu is open, so a grid of hundreds of items builds no actions.
function Lazy({ as, actions }: { as: 'context' | 'dropdown'; actions: () => Actions }) {
  return <ActionMenuItems as={as} actions={actions()} />
}

/** The (…) menu of an artist or label page. */
export function PictureMenu({
  kind,
  name,
  has,
  artistId,
}: {
  kind: PictureKind
  name: string
  has: boolean
  artistId?: number
}) {
  const qc = useQueryClient()
  return (
    <MoreMenu label={`More ${kind} actions`} actions={() => pictureActions(qc, kind, name, has, artistId)} />
  )
}
