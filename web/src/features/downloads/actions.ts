import { FileArchive, FileDown, Smartphone } from 'lucide-react'
import { toast } from '@/lib/toast'

import { call } from '@/features/auth/api'
import { queryTracks, type TrackQuery } from '@/features/library/api'
import { absolute } from '@/features/player'
import { target, type Target } from '@/features/plans/api'
import type { Action } from '@/features/shell/item-actions'
import { getClient } from '@/lib/connection'
import { KrillPlayer, isNative, type DownloadCollection } from '@/lib/platform'
import { createMemoryValue } from '@/lib/store'

import { formatBytes, toDownloadRow, type DownloadRow } from './api'
import { idFilters } from './filter'

/** The open download dialog: into the app (Android), or one track as a file. */
export const downloadDialog = createMemoryValue<
  | { kind: 'app'; title: string; rows: DownloadRow[]; collection?: DownloadCollection }
  | { kind: 'file'; title: string; trackId: number }
  | null
>(null)

/** Saves a file from a signed link: the browser's download, or the phone's Downloads folder. */
export async function saveFile(url: string, name: string) {
  if (isNative()) return KrillPlayer.saveFile({ url, name: name.replace(/[\\/:*?"<>|]/g, '-') })
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  a.click()
}

/** The original files as one ZIP (decision 142). */
export async function saveZip(what: Target, name: string) {
  try {
    const zip = await call(
      getClient().POST('/api/zip', { body: { target: target(what), name: name.slice(0, 200) } }),
    )
    await saveFile(absolute(zip.url), zip.name)
    toast.success(`Downloading “${zip.name}” (${formatBytes(zip.bytes)})`, {
      description: isNative() ? 'It goes to the phone’s Downloads folder.' : undefined,
    })
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** The tracks of a target, albums in track order, chosen tracks in the order given. */
export async function rowsOf(what: Target): Promise<DownloadRow[]> {
  const rows: DownloadRow[] = []
  const read = async (query: TrackQuery) => {
    let cursor: string | undefined
    do {
      const page = await queryTracks(
        { sort: ALBUM_ORDER, ...query },
        { cursor, limit: 500, with_total: false },
      )
      rows.push(...page.items.map(toDownloadRow))
      cursor = page.next_cursor ?? undefined
    } while (cursor)
  }
  if ('query' in what) await read(what.query)
  else {
    const [field, ids] = 'album_ids' in what ? ['album_id', what.album_ids] : ['id', what.track_ids]
    for (const filter of idFilters(field, ids)) await read({ filter })
    if ('track_ids' in what) {
      const at = new Map(ids.map((id, i) => [id, i]))
      rows.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0))
    }
  }
  return rows
}
const ALBUM_ORDER = ['album', 'disc_no', 'track_no'].map((field) => ({ field, desc: false }))

type Of = Target | (() => Promise<Target>)
const resolve = (t: Of) => (typeof t === 'function' ? t() : Promise.resolve(t))

/** The Download group every item's menu shows: into the app (Android only), and as a ZIP, or for
 * a single track the file itself. */
export function downloadActions(title: string, of: Of, collection?: DownloadCollection): Action[] {
  const one =
    typeof of === 'object' && 'track_ids' in of && of.track_ids.length === 1 ? of.track_ids[0] : null
  const failed = (e: Error) => void toast.error(e.message)
  return [
    ...(isNative()
      ? [
          {
            label: 'Download to app…',
            Icon: Smartphone,
            onSelect: () =>
              void resolve(of)
                .then(rowsOf)
                .then((rows) => downloadDialog.set({ kind: 'app', title, rows, collection }), failed),
          },
        ]
      : []),
    one === null
      ? {
          label: 'Download as ZIP',
          Icon: FileArchive,
          onSelect: () => void resolve(of).then((t) => saveZip(t, title), failed),
        }
      : {
          label: 'Download file…',
          Icon: FileDown,
          onSelect: () => downloadDialog.set({ kind: 'file', title, trackId: one }),
        },
  ]
}
