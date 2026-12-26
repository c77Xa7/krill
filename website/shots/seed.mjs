// node website/shots/seed.mjs [api]: ratings, plays, playlists, stations and mixes for the demo library.
import { albums } from './catalogue.mjs'
import { login } from './login.mjs'
const API = process.argv[2] ?? 'http://127.0.0.1:4761'
const token = await login(API)
const call = async (method, path, body) => { const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${await r.text()}`); return r.status === 204 ? null : r.json() }
const put = (k, value) => call('PUT', `/api/me/settings/${k}`, { value })
await put('ui.theme', { mode: 'dark', accents: { dark: '#C6FF00', light: '#FF2E88' } })
const lib = await call('GET', '/api/library/settings')
await call('PUT', '/api/library/settings', { ...lib, read_only: false, musicbrainz_enabled: false, bandcamp_enabled: false })
const tracks = (await call('POST', '/api/tracks/query', { limit: 500, with_total: false })).items
const rnd = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x) }
const now = Date.now()
for (const [i, t] of tracks.entries()) {
  const r = rnd(i)
  if (r > .3) await call('PUT', `/api/tracks/${t.id}/personal`, { rating: r > .82 ? 100 : r > .55 ? 80 : 60, loved: r > .86 })
  for (let k = 0; k < Math.floor(rnd(i + 900) ** 2 * 6); k++) await call('POST', '/api/plays', { track_id: t.id, kind: 'play', played_seconds: 420, at: new Date(now - rnd(i * 9 + k) * 50 * 864e5).toISOString() })
}
const of = (f) => tracks.filter(f).map((t) => t.id)
const pick = (seed, n, f = () => true) => tracks.filter(f).sort((a, b) => rnd(a.id * seed) - rnd(b.id * seed)).slice(0, n).map((t) => t.id)
const folder = {}
for (const name of ['Sets', 'Home']) folder[name] = (await call('POST', '/api/playlist-folders', { name })).id
const G = (...g) => (t) => g.includes(t.genre)
for (const [name, ids, f] of [['Warehouse, 2 a.m.', pick(3, 24, G('Techno', 'Electro')), 'Sets'], ['Sunrise Closers', pick(5, 14, G('House', 'Ambient', 'Downtempo')), 'Sets'], ['Low End Theory of Rooms', pick(7, 16, G('Dub', 'Drum & Bass')), 'Sets'], ['Rain on the Skylight', pick(11, 22, G('Ambient', 'Modern Classical')), 'Home'], ['Sunday, Slowly', pick(13, 19, G('Jazz', 'Folk', 'Downtempo')), 'Home'], ['Long Drives North', pick(17, 21, G('Post-Rock', 'Synthpop', 'IDM')), null], ['New to Me', pick(19, 12), null]])
  await call('POST', '/api/playlists', { name, track_ids: ids, folder_id: f && folder[f] })
await call('POST', '/api/playlists', { name: 'Four Stars and Up', kind: 'smart', query: { filter: { rules: [{ field: 'rating', op: 'gte', value: 80 }] }, sort: [{ field: 'rating', desc: true }] }, limit: 100 })
const st = [['Ferrite FM', 'DE', 52.52, 13.4, ['Techno', 'Electro'], 'Late night'], ['Harbour Radio', 'NO', 60.39, 5.32, ['Jazz', 'Folk'], 'Mellow'], ['Undertow', 'PT', 38.72, -9.14, ['Dub', 'House'], 'Warm'], ['Static Garden', 'JP', 35.68, 139.69, ['Ambient', 'Modern Classical'], 'Calm'], ['Sodium Row', 'GB', 51.45, -2.59, ['Drum & Bass'], 'Driving'], ['Parlour', 'US', 41.88, -87.63, ['House', 'Downtempo'], 'Warm'], ['Cairn', 'IS', 64.15, -21.94, ['Post-Rock', 'Ambient'], 'Calm'], ['Kilowatt', 'NL', 51.92, 4.48, ['Techno', 'IDM'], 'Driving'], ['Mezzogiorno', 'IT', 40.85, 14.27, ['Jazz', 'Downtempo'], 'Mellow'], ['Night Desk', 'AU', -37.81, 144.96, ['Electro', 'Synthpop'], 'Late night']]
for (const [i, [name, cc, latitude, longitude, genres, mood]] of st.entries()) await call('POST', '/api/radio/stations', { name, stream_url: `https://stream.example/${i}`, country_code: cc, latitude, longitude, genres, mood, bitrate: i % 3 ? 192 : 320, codec: 'MP3', always_live: true, favourite: i % 3 === 0, image_url: `https://covers.example/${String((i * 4 + 1) % albums.length).padStart(2, '0')}.jpg` })
for (const [i, [title, artist, genre, mood]] of [['Three Hours in the Turbine Hall', 'Halden Vey', 'Techno', 'Driving'], ['Kitchen Table Sessions 12', 'Yuna Castell', 'House', 'Warm'], ['Fog Over the Estuary', 'Marlowe Quay', 'Dub', 'Late night'], ['A Slow Hour with Wren Saito', 'Wren Saito', 'Modern Classical', 'Calm'], ['Offcuts Live, All Vinyl', 'Nine Offcuts', 'Electronic', 'Playful'], ['174 and Falling', 'Brisk Hollander', 'Drum & Bass', 'Driving'], ['Lamp On, Lamp Off', 'Lumen Ostrey', 'Ambient', 'Calm'], ['Bluewharf at Closing Time', 'The Lantern Index', 'Jazz', 'Mellow'], ['Voltage Picnic', 'Merrin Dask', 'Electro', 'Playful'], ['Sixty Minutes of Weather', 'Ostra Fold', 'Ambient', 'Calm'], ['Second Room, First Light', 'Mirrel Tane', 'House', 'Warm'], ['Machine Vespers', 'Orrin Dace', 'Techno', 'Late night']].entries())
  await call('POST', '/api/mixes', { url: `https://mixes.example/${i}`, title, artist, genres: [genre], mood, favourite: i % 4 === 0, released: `2025-${String(12 - (i % 12)).padStart(2, '0')}-0${1 + (i % 8)}`, image_url: `https://covers.example/${String((i * 5 + 8) % albums.length).padStart(2, '0')}.jpg` })
console.log(tracks.length, 'tracks seeded')
