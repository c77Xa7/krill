import { vi } from 'vitest'

import { getClient, LOCAL, serverUrlStore } from '@/lib/connection'

import { fromApple, fromMusicBrainz, mergeReleases, releaseWindow } from './releases'
import { answer, filterReleases, mixStore, onAir, stationStore } from './server'

const station = {
  name: ' Rinse ',
  stream_url: 'https://radio.example/live',
  favourite: false,
  always_live: false,
}
const mix = { url: 'https://soundcloud.com/a/b', title: 'A mix', favourite: false }

beforeEach(() => {
  localStorage.clear()
  serverUrlStore.set(LOCAL)
})
afterEach(() => vi.unstubAllGlobals())

describe('without a server', () => {
  it('keeps stations and mixes on the device, and sends nothing out', async () => {
    const out = vi.fn()
    vi.stubGlobal('fetch', out)
    const api = getClient()
    const added = await api.POST('/api/radio/stations', { body: { ...station, genres: ['Garage'] } })
    expect(added.data).toMatchObject({ id: 1, name: 'Rinse', stream_url: 'https://radio.example/live' })
    const params = { path: { station_id: 1 } }
    await api.PUT('/api/radio/stations/{station_id}', { params, body: { ...station, name: 'Rinse FM' } })
    expect((await api.GET('/api/radio/stations')).data?.map((s) => s.name)).toEqual(['Rinse FM'])
    const play = await api.POST('/api/radio/stations/{station_id}/play', { params })
    expect(play.data?.url).toBe('https://radio.example/live')
    await api.DELETE('/api/radio/stations/{station_id}', { params })
    expect(stationStore.get()).toEqual([])

    await api.POST('/api/mixes', { body: { ...mix, genres: ['Garage'] } })
    expect(mixStore.get()[0]).toMatchObject({ id: 1, source: 'soundcloud' })
    const terms = await api.GET('/api/vocab', { params: { query: { kind: 'genre' } } })
    expect(terms.data).toMatchObject([{ name: 'Garage', mixes: 1 }])
    expect(out).not.toHaveBeenCalled()
  })

  it('says why it refuses, and that a library needs a server', async () => {
    const bad = await getClient().POST('/api/radio/stations', { body: { ...station, stream_url: 'nope' } })
    expect(bad.response.status).toBe(422)
    expect(bad.error).toEqual({ detail: 'Use an http:// or https:// address' })
    const albums = await answer(new Request(`${LOCAL}/api/albums`))
    expect(albums.status).toBe(404)
  })

  it('knows a station that is on air over midnight', async () => {
    await getClient().POST('/api/radio/stations', {
      body: { ...station, live_from: '22:00', live_to: '04:00', time_zone: 'UTC' },
    })
    const [s] = stationStore.get()
    expect(onAir(s, new Date('2026-01-01T23:30:00Z'))).toBe(true)
    expect(onAir(s, new Date('2026-01-01T03:59:00Z'))).toBe(true)
    expect(onAir(s, new Date('2026-01-01T12:00:00Z'))).toBe(false)
  })
})

describe('new releases without a library', () => {
  const window = { start: '2026-11-26', end: '2027-01-26' }
  const apple = fromApple({
    'im:name': { label: 'Night Bus - EP' },
    'im:artist': { label: 'Wren Saito' },
    'im:image': [{ label: 'https://is1.example/image/thumb/x.jpg/170x170bb.png' }],
    'im:itemCount': { label: '4' },
    'im:releaseDate': { label: '2026-12-11T00:00:00-07:00' },
    rights: { label: '℗ 2026 Small Label' },
    id: { label: 'https://music.apple.com/gb/album/1?uo=2' },
    category: { attributes: { label: 'Electronic' } },
  })
  const mb = (title: string, date: string) =>
    fromMusicBrainz({
      id: title,
      title,
      'first-release-date': date,
      'primary-type': 'Album',
      'artist-credit': [{ name: 'Wren Saito' }],
    })

  it('reads both sources as one list', () => {
    const rows = mergeReleases([apple, mb('Night Bus', '2026-12-11'), mb('Later', '2027-01-02')], window)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      title: 'Night Bus',
      kind: 'ep',
      label: 'Small Label',
      cover_url: 'https://is1.example/image/thumb/x.jpg/600x600bb.jpg',
      sources: [{ source: 'apple' }, { source: 'musicbrainz' }],
    })
  })

  it('leaves out what is outside the two months or has no full date', () => {
    expect(mergeReleases([mb('Old', '2026-11-01'), mb('Vague', '2026-12')], window)).toEqual([])
    expect(releaseWindow(new Date(2026, 2, 31))).toEqual({ start: '2026-02-28', end: '2026-04-30' })
  })

  it('filters, sorts and pages them', () => {
    const rows = mergeReleases([apple, mb('Aerial', '2027-01-02')], window)
    const ask = (q: string) => filterReleases(rows, new URLSearchParams(q))
    expect(ask('sort=title&desc=false').items.map((r) => r.title)).toEqual(['Aerial', 'Night Bus'])
    expect(ask('q=small').items.map((r) => r.title)).toEqual(['Night Bus'])
    expect(ask('source=musicbrainz&limit=1')).toMatchObject({ total: 1, next_offset: null })
    expect(ask('limit=1').next_offset).toBe(1)
  })
})

describe('a station’s own picture, without a server', () => {
  it('is kept small on the device through edits, and goes when it is removed', async () => {
    const png = 'iVBORw0KGgo='
    vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 1024, height: 512 }))
    const draw = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(`data:image/png;base64,${png}`)
    const api = getClient()
    await api.POST('/api/radio/stations', { body: station })
    const params = { path: { station_id: 1 } }
    const put = await api.PUT('/api/radio/stations/{station_id}/image', {
      params,
      body: { image_base64: png },
    })
    expect(put.response.status).toBe(204)
    expect(draw).toHaveBeenCalledWith(expect.anything(), 0, 0, 256, 128)
    await api.PUT('/api/radio/stations/{station_id}', { params, body: { ...station, name: 'New name' } })
    expect(stationStore.get()[0]).toMatchObject({ name: 'New name', custom_image: true })
    const got = await api.GET('/api/radio/stations/{station_id}/image', { params, parseAs: 'blob' })
    expect(got.response.headers.get('content-type')).toBe('image/png')
    await api.DELETE('/api/radio/stations/{station_id}/image', { params })
    expect(stationStore.get()[0].custom_image).toBe(false)
    expect((await api.GET('/api/radio/stations/{station_id}/image', { params })).response.status).toBe(404)
    vi.restoreAllMocks()
  })
})
