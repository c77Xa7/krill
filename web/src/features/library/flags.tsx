import type { Schemas } from '@krill/api-client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { toast } from '@/lib/toast'

import { call } from '@/features/auth/api'
import { fieldName } from '@/features/tidy/api'
import { useUserSettings } from '@/features/tracks/columns'
import { idFilters } from '@/features/downloads/filter'
import type { FilterGroup } from '@/features/library/api'
import { getClient } from '@/lib/connection'
import { createStoredValue } from '@/lib/store'
import { putUserSetting } from '@/lib/user-settings'

export type FlagRule = NonNullable<Schemas['FlagQuery']['rules']>[number]
/** A rule the user (or the assistant, once approved) made. */
export type CustomRule = Schemas['CustomRule'] & { on: boolean }
export type FlagRules = { rules: FlagRule[]; fields: string[]; custom: CustomRule[] }

/** Settings, Library, Issue Flags: what marks an album as having a problem. */
export const FLAG_RULES: { id: FlagRule; label: string }[] = [
  {
    id: 'genre_not_listed',
    label: 'A genre that is not in the genre list',
  },
  { id: 'mixed_years', label: 'Tracks from different years' },
  { id: 'mixed_genres', label: 'Tracks in different genres' },
  { id: 'mixed_compilation_flag', label: 'Marked as a compilation on only some tracks' },
  { id: 'album_artist_spelling', label: 'The album artist spelt differently on other tracks' },
  { id: 'missing_art', label: 'No cover art' },
  { id: 'missing_track_number', label: 'A track without a track number' },
  { id: 'missing_tracks', label: 'Track numbers left out, so tracks may be missing' },
  { id: 'missing_tracks_musicbrainz', label: 'Tracks missing, by MusicBrainz (after a check in Health)' },
  { id: 'missing_tags', label: 'A track without one of these tags' },
]
export const FLAG_KEY = 'ui.flag_rules'
const DEFAULT: FlagRules = {
  rules: ['genre_not_listed', 'mixed_years', 'mixed_genres', 'missing_art'],
  fields: ['title', 'artist', 'album'],
  custom: [],
}

export function useFlagRules(): [FlagRules, (next: FlagRules) => void] {
  const qc = useQueryClient()
  const v = useUserSettings().data?.[FLAG_KEY] as Partial<FlagRules> | undefined
  const known = new Set(FLAG_RULES.map((r) => r.id))
  const value: FlagRules = {
    rules: Array.isArray(v?.rules) ? v.rules.filter((r) => known.has(r)) : DEFAULT.rules,
    fields: Array.isArray(v?.fields) ? v.fields.filter((f) => typeof f === 'string') : DEFAULT.fields,
    custom: Array.isArray(v?.custom) ? v.custom.filter((c) => c?.id && c.name) : DEFAULT.custom,
  }
  const set = (next: FlagRules) => {
    // A settings read already on its way would put the old rules back.
    void qc.cancelQueries({ queryKey: ['user-settings'] })
    qc.setQueryData<Record<string, unknown>>(['user-settings'], (old) => ({ ...old, [FLAG_KEY]: next }))
    void putUserSetting(FLAG_KEY, next).catch((e: Error) => {
      toast.error(`Couldn’t save the issue flags: ${e.message}`)
      void qc.invalidateQueries({ queryKey: ['user-settings'] })
    })
  }
  return [value, set]
}

export const findFlags = (body: Schemas['FlagQuery']) =>
  call(getClient().POST('/api/library/album-flags', { body }))

/** Album id -> what is wrong with it, in words, by the user's rules. `albumId` asks about that
 * album only. */
export function useAlbumFlags(enabled: boolean, albumId?: number): Map<number, string[]> {
  const [value] = useFlagRules()
  return useFlagQuery(enabled, { ...flagQuery(value), album_id: albumId ?? null }).flags
}

type Tab = 'albums' | 'artists' | 'tracks'
const onlyStore = createStoredValue<Partial<Record<Tab, boolean>>>('krill.issuesOnly', {})
const pickedStore = createStoredValue<Partial<Record<Tab, string[]>>>('krill.issuesPicked', {})
const MISSING = 'missing:' // a picked tag that must not be missing: "missing:albumartist"

/** Every issue a filter can look for, switched on in Settings or not. */
function issueOptions(value: FlagRules): { id: string; label: string }[] {
  const tags = [...new Set(['albumartist', ...value.fields])]
  return [
    ...tags.map((f) => ({ id: MISSING + f, label: `No ${fieldName(f).toLowerCase()}` })),
    ...FLAG_RULES.filter((r) => r.id !== 'missing_tags'),
    ...value.custom.map((c) => ({ id: c.id, label: c.name })),
  ]
}

/** What to look for: only the picked issues, or with none picked the rules on in Settings. */
export function flagQuery(value: FlagRules, picked: string[] = []): Schemas['FlagQuery'] {
  if (!picked.length)
    return { rules: value.rules, fields: value.fields, custom: value.custom.filter((c) => c.on) }
  const fields = picked.filter((p) => p.startsWith(MISSING)).map((p) => p.slice(MISSING.length))
  const rules = FLAG_RULES.map((r) => r.id).filter((id) => picked.includes(id))
  return {
    rules: fields.length ? [...rules, 'missing_tags'] : rules,
    fields,
    custom: value.custom.filter((c) => picked.includes(c.id)),
  }
}

/** "Albums with issues only" in a tab's filters: whether it is on, which issues are picked (none:
 * any of them), and the filter with it added. Tracks and artists match when they are on such an
 * album. */
export function useIssuesOnly(tab: Tab) {
  const on = !!onlyStore.use()[tab]
  const [value] = useFlagRules()
  const options = issueOptions(value)
  const stored = pickedStore.use()[tab] ?? []
  const picked = stored.filter((id) => options.some((o) => o.id === id))
  const { flags, ready, error } = useFlagQuery(on, flagQuery(value, picked))
  const ids = [...flags.keys()]
  // No album has id 0: no flagged album matches nothing. So it is until they are known, or when that
  // fails: "Change" on this filter must never reach every track.
  const mine: FilterGroup | null = on
    ? { op: 'or', rules: idFilters('album_id', ready && ids.length ? ids : [0]) }
    : null
  return {
    on,
    set: (value: boolean) => onlyStore.set({ ...onlyStore.get(), [tab]: value }),
    options,
    picked,
    /** Why the issues could not be looked up. */
    error,
    pick: (ids: string[]) => pickedStore.set({ ...pickedStore.get(), [tab]: ids }),
    add: (filter: FilterGroup | null): FilterGroup | null =>
      mine ? { op: 'and', rules: filter ? [filter, mine] : [mine] } : filter,
  }
}

function useFlagQuery(enabled: boolean, query: Schemas['FlagQuery']) {
  const custom = query.custom ?? []
  const body = { ...query, album_id: query.album_id ?? null }
  const any = (query.rules?.length ?? 0) + custom.length > 0
  const q = useQuery({
    queryKey: ['album-flags', body],
    queryFn: () => findFlags(body),
    enabled: enabled && any,
    staleTime: 60_000,
  })
  const names = new Map<string, string>([...FLAG_RULES, ...custom.map((c) => ({ id: c.id, label: c.name }))].map((r) => [r.id, r.label])) // prettier-ignore
  const flags = new Map(
    (q.data ?? []).map((a) => [
      a.id,
      a.flags.map((f) =>
        f === 'missing_tags'
          ? `A track without: ${a.missing.map(fieldName).join(', ')}`
          : (names.get(f) ?? f),
      ),
    ]),
  )
  return { flags, ready: q.isSuccess || !any, error: q.error?.message ?? null }
}

/** The issue icon on a cover; its name lists the problems. */
export function FlagMark({ flags }: { flags: string[] }) {
  const text = flags.join('; ')
  return (
    <span
      title={text}
      className="flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-outline bg-warning text-warning-foreground"
    >
      {/* The triangle's weight sits low in its box: up a little, it looks centred in the circle. */}
      <TriangleAlert className="block size-3 -translate-y-px" strokeWidth={2.75} aria-hidden="true" />
      <span className="sr-only">Issues: {text}</span>
    </span>
  )
}
