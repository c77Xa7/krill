import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import type { TrackQuery } from '@/features/library/api'
import { getClient } from '@/lib/connection'

export type Plan = Schemas['PlanOut']
export type PlanItem = Schemas['PlanItemOut']
export type BatchOp = Schemas['BatchRequest']['ops'][number]
export type OrganiseRow = Schemas['OrganisePreviewRow']
export type HealthReport = Schemas['HealthReport']
export type Finding = Schemas['Finding']
export type ArtSource = Schemas['ArtRequest']['source']
export type ConvertFormat = Schemas['ConvertFormat']
export type ConvertOptions = Omit<Schemas['ConvertRequest'], 'target'>

/** Which tracks a plan covers: IDs (in this order), albums' tracks (album by album), or a track
 * query (in its sort order). */
export type Target = { track_ids: number[] } | { album_ids: number[] } | { query: TrackQuery }
export const target = (t: Target): Schemas['Target'] =>
  'track_ids' in t
    ? { track_ids: t.track_ids, album_ids: null, query: null }
    : 'album_ids' in t
      ? { track_ids: null, album_ids: t.album_ids, query: null }
      : {
          track_ids: null,
          album_ids: null,
          query: {
            filter: t.query.filter ?? null,
            q: t.query.q ?? null,
            sort: t.query.sort ?? [],
            include_missing: false,
          },
        }

const api = () => getClient()
const plan = (id: number) => ({ params: { path: { plan_id: id } } })

export const listPlans = (status: string) =>
  call(api().GET('/api/plans', { params: { query: { status, limit: 200 } } }))
export const getPlan = (id: number) => call(api().GET('/api/plans/{plan_id}', plan(id)))
export const listPlanItems = (id: number, offset: number, limit: number) =>
  call(
    api().GET('/api/plans/{plan_id}/items', {
      params: { path: { plan_id: id }, query: { offset, limit } },
    }),
  )

/** Every item of a plan, a page at a time (plans hold at most 20,000). */
export async function listAllPlanItems(id: number): Promise<PlanItem[]> {
  const out: PlanItem[] = []
  for (;;) {
    const page = await listPlanItems(id, out.length, 500)
    out.push(...page.items)
    if (!page.items.length || out.length >= page.total) return out
  }
}

export const setIncluded = (id: number, include: boolean, itemIds: number[] | null) =>
  call(api().POST('/api/plans/{plan_id}/include', { ...plan(id), body: { include, item_ids: itemIds } }))
export const editPlanItem = (
  id: number,
  itemId: number,
  body: { include?: boolean; new?: Record<string, string[] | null> },
) =>
  call(
    api().PATCH('/api/plans/{plan_id}/items/{item_id}', {
      params: { path: { plan_id: id, item_id: itemId } },
      body: { include: body.include ?? null, new: body.new ?? null },
    }),
  )
export const approvePlan = (id: number) => call(api().POST('/api/plans/{plan_id}/approve', plan(id)))
export const rejectPlan = (id: number) => call(api().POST('/api/plans/{plan_id}/reject', plan(id)))
export const undoPlan = (id: number) => call(api().POST('/api/plans/{plan_id}/undo', plan(id)))

/** A plan's image as a Blob (needs the bearer token, so plain <img src> cannot load it). */
export async function fetchPlanImage(id: number, imageId: number): Promise<Blob> {
  const res = await api().GET('/api/plans/{plan_id}/images/{image_id}', {
    params: { path: { plan_id: id, image_id: imageId } },
    parseAs: 'blob',
  })
  if (!res.response.ok || !(res.data instanceof Blob)) throw new ApiError('No image', res.response.status)
  return res.data
}

// Building plans
/** With `organise`, the plan also moves the changed files to where the organiser pattern puts
 * them with their new tags. */
export const createBatchPlan = (t: Target, ops: BatchOp[], organise = false) =>
  call(api().POST('/api/plans/batch', { body: { target: target(t), ops, organise } }))
/** How many tracks the operations would change, without storing a plan. */
export const countBatchPlan = (t: Target, ops: BatchOp[]) =>
  call(api().POST('/api/plans/batch/count', { body: { target: target(t), ops, organise: false } }))
export const previewOrganise = (t: Target, pattern: string | null) =>
  call(
    api().POST('/api/organise/preview', {
      body: { target: target(t), pattern, cleanup_empty: false },
    }),
  )
export const createOrganisePlan = (t: Target, pattern: string | null, cleanupEmpty: boolean) =>
  call(
    api().POST('/api/plans/organise', {
      body: { target: target(t), pattern, cleanup_empty: cleanupEmpty },
    }),
  )
export const createArtPlan = (
  t: Target,
  source: ArtSource,
  imageBase64: string | null,
  saveAs: string | null,
) =>
  call(
    api().POST('/api/plans/art', {
      body: { target: target(t), source, image_base64: imageBase64, save_as: saveAs },
    }),
  )
export const lookupMusicBrainz = (albumId: number, includeArt: boolean, releaseId: string | null = null) =>
  call(
    api().POST('/api/albums/{album_id}/musicbrainz', {
      params: { path: { album_id: albumId } },
      body: { include_art: includeArt, release_id: releaseId },
    }),
  )
/** `page`: the album page copied from the user's own browser, when Bandcamp refuses Krill. */
export const lookupBandcamp = (albumId: number, url: string, includeArt: boolean, page?: string) =>
  call(
    api().POST('/api/albums/{album_id}/bandcamp', {
      params: { path: { album_id: albumId } },
      body: { url, include_art: includeArt, page: page ?? null },
    }),
  )
export const searchTags = (albumId: number, artist: string | null, album: string | null) =>
  call(
    api().POST('/api/albums/{album_id}/tag-search', {
      params: { path: { album_id: albumId } },
      body: { artist, album },
    }),
  )

/** A release a tag search found (the `tag_search` job's result). */
export type TagCandidate = {
  source: 'musicbrainz' | 'bandcamp' // Bandcamp: only from a link, never in search results
  id: string
  url: string
  title: string
  artist: string
  date?: string | null
  country?: string | null
  label?: string | null
  format?: string | null
  track_count?: number | null
  disc_count?: number | null
  score?: number
  cover_url?: string | null
}
export type TagSearchResult = {
  artist: string
  album: string
  track_count: number
  candidates: TagCandidate[]
  errors: Record<string, string>
}
export const getHealthReport = () => call(api().GET('/api/library/health-report'))

/** A file's bytes as base64, for the JSON art upload. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export const listConvertFormats = () => call(api().GET('/api/convert/formats'))
export const createConvertPlan = (t: Target, options: ConvertOptions) =>
  call(api().POST('/api/plans/convert', { body: { target: target(t), ...options } }))
/** The whole library, as one plan or more (the plan size limit splits it). */
export const createConvertLibraryPlans = (options: Schemas['ConvertLibraryRequest']) =>
  call(api().POST('/api/plans/convert-library', { body: options }))
/** Removing whole tags from every file: what there is, how many files, and the plans. */
export type LibraryTag = Schemas['LibraryTag']
export const listLibraryTags = () => call(api().GET('/api/library/tags'))
export const countRemoveTags = (tags: string[]) =>
  call(api().POST('/api/plans/remove-tags/count', { body: { tags } }))
export const createRemoveTagsPlans = (tags: string[]) =>
  call(api().POST('/api/plans/remove-tags', { body: { tags } }))
export const createDeletePlan = (t: Target, cleanupFolders: boolean) =>
  call(api().POST('/api/plans/delete', { body: { target: target(t), cleanup_folders: cleanupFolders } }))

/** Health: fix every finding of a kind at once, or delete the duplicates. */
export type FixAll = Schemas['FixAll']
export const previewHealthFix = (fix: FixAll) =>
  call(api().POST('/api/library/health-fix/preview', { body: fix }))
export const createHealthFix = (fix: FixAll) => call(api().POST('/api/library/health-fix', { body: fix }))

/** Health: look albums up on MusicBrainz, a job of minutes to hours. */
export type LookupAll = Schemas['LookupAll']
export type LookupResult = {
  plan_id: number | null
  checked: number
  total: number
  found: number
  stopped: boolean
  note: string | null
}
export const startHealthLookup = (body: LookupAll) => call(api().POST('/api/library/health-lookup', { body }))
export const getHealthLookup = () => call(api().GET('/api/library/health-lookup'))
