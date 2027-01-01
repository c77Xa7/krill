import { useQuery } from '@tanstack/react-query'

import { listTerms, type Term, type TermKind } from './api'

/** The shared genre, mood and style lists. Genres include the music library's own. */
export function useTerms(kind: TermKind, enabled = true) {
  return useQuery({ queryKey: ['vocab', kind], queryFn: () => listTerms(kind), staleTime: 60_000, enabled })
}

/** What has a term: tracks, stations and mixes together. */
export const inUse = (t: Term) => t.tracks + t.stations + t.mixes

/** What every genre box suggests: the list chosen in Settings and nothing else, the genres in use
 * first. While that list is empty, the library's genres. */
export function genreNames(terms: Term[]): string[] {
  const listed = terms.filter((t) => t.listed)
  const from = listed.length ? listed : terms
  return [...from.filter(inUse), ...from.filter((t) => !inUse(t))].map((t) => t.name)
}
