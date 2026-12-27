import { getClient, LOCAL, serverUrlStore } from '@/lib/connection'
import { zip as zipped } from '@/test/zip'

import { mixStore, stationStore } from './server'

const zip = (entries: Record<string, string>) => zipped(entries) as unknown as File
const send = (file: File) =>
  getClient().POST('/api/radio/import/static', { body: '', bodySerializer: () => file })

const backup = {
  stations: [
    {
      id: 'one',
      streamUrl: 'http://stream.example/one',
      radioBrowserUuid: 'aaaaaaaa-0000-0000-0000-000000000001',
      nameSource: 'Radio One Source',
      nameOverride: 'Radio One',
      imageSource: 'https://img.example/one.png',
      imageOverride: 'file:///data/user/0/images/one.jpg',
      countryCodeSource: 'us',
      latitudeSource: 35.6,
      longitudeOverride: 999,
      genres: ['pop', 'Electronic'],
      isFavorite: true,
      liveTimesFrom: '08:00',
      liveTimesTo: '20:00',
      dateAddedEpochMillis: 1700000000000,
    },
    { id: 'two', streamUrl: 'https://stream.example/two', nameSource: 'Two FM', is24x7: true },
    { id: 'x', streamUrl: 'ftp://nope.example/', nameSource: 'Bad' },
  ],
  mixes: [
    {
      url: 'https://soundcloud.com/dj/set',
      fullTitle: 'DJ - Summer Set',
      sourceRadio: 'Radio One',
      genre: 'pop, house',
      releasedDate: '05/07/2024',
    },
  ],
}

beforeEach(() => {
  localStorage.clear()
  serverUrlStore.set(LOCAL)
})

it('brings a STATIC backup in without a server, and updates on a second import', async () => {
  const file = zip({ 'stations.json': JSON.stringify(backup), 'images/one.jpg': 'a', 'images/two.jpg': 'b' })
  const first = await send(file)
  expect(first.error).toBeUndefined()
  expect(first.data).toMatchObject({
    stations_added: 2,
    stations_skipped: 1,
    mixes_added: 1,
    terms_added: 3,
    images_not_kept: 1, // Two FM's has no address on the web
    skipped: ['Bad: Use an http:// or https:// address'],
  })
  expect(stationStore.get()[0]).toMatchObject({
    id: 1,
    name: 'Radio One',
    image_url: 'https://img.example/one.png',
    country_code: 'US',
    time_zone: 'America/New_York',
    latitude: 35.6,
    longitude: null,
    favourite: true,
    live_from: '08:00',
    created_at: '2023-11-14T22:13:20.000Z',
  })
  expect(mixStore.get()[0]).toMatchObject({
    title: 'DJ - Summer Set',
    show: 'Radio One',
    source: 'soundcloud',
    genres: ['pop', 'house'],
    released: '2024-07-05',
  })

  mixStore.set(mixStore.get().map((m) => ({ ...m, description: 'Mine' })))
  const again = await send(file)
  expect(again.data).toMatchObject({
    stations_added: 0,
    stations_updated: 2,
    mixes_updated: 1,
    terms_added: 0,
  })
  expect(stationStore.get().map((s) => s.id)).toEqual([1, 2])
  expect(mixStore.get()[0].description).toBe('Mine')
})

it('refuses what is not a STATIC backup, and changes nothing', async () => {
  const why = async (file: File) => (await send(file)).error
  expect(await why(Buffer.from('not a zip') as unknown as File)).toEqual({
    detail: 'This is not a zip file.',
  })
  expect(await why(zip({ 'other.json': '{}' }))).toEqual({
    detail: 'This is not a STATIC backup: it has no stations.json.',
  })
  expect(await why(zip({ 'stations.json': '{"stations": [' }))).toEqual({
    detail: 'This backup is damaged: Krill cannot read it.',
  })
  expect(stationStore.get()).toEqual([])
})
