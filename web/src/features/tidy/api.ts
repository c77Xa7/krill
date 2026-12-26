import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

const api = () => getClient()

export type TidyOptions = Schemas['TidyOptions']
export type TidyGroup = Schemas['TidyGroup']

export const listTidyFields = () => call(api().GET('/api/tidy/fields'))

export const findTidyGroups = (field: string, options: TidyOptions) =>
  call(api().POST('/api/tidy/groups', { body: { field, options } }))

export const createTidyPlan = (
  field: string,
  merges: { values: string[]; to: string }[],
  organise: boolean,
) => call(api().POST('/api/tidy/plan', { body: { field, merges, organise } }))

export const NAMES: Record<string, string> = {
  albumartist: 'Album artist',
  artist: 'Artist',
  album: 'Album',
  title: 'Title',
  genre: 'Genre',
  label: 'Label',
  publisher: 'Publisher',
  composer: 'Composer',
  conductor: 'Conductor',
  lyricist: 'Lyricist',
  mood: 'Mood',
  style: 'Style',
  grouping: 'Grouping',
  remixer: 'Remixer',
  producer: 'Producer',
  albumartistsort: 'Album artist sort',
  artistsort: 'Artist sort',
  copyright: 'Copyright',
  language: 'Language',
  releasecountry: 'Release country',
  releasetype: 'Release type',
  date: 'Date (year)',
  comment: 'Comment',
  tracknumber: 'Track number',
  tracktotal: 'Track total',
  discnumber: 'Disc number',
  disctotal: 'Disc total',
  compilation: 'Compilation',
  originaldate: 'Original date',
  catalognumber: 'Catalogue number',
  barcode: 'Barcode',
  isrc: 'ISRC',
  media: 'Media',
  bpm: 'BPM',
  initialkey: 'Key',
}

/** A tag field's name for people: known ones by name, others as the tag is called. */
export const fieldName = (f: string) => NAMES[f] ?? f

/** Fields whose values are company names, where "Records" and "Ltd" are often added or left out. */
export const COMPANY_FIELDS = /label|publisher|organi[sz]ation|copyright/
