import { ApiError } from '@/features/auth/api'
import { activeLine } from '@/features/player/lyrics-panel'
import { describe, expect, it, vi } from 'vitest'

import {
  WebAudioEngine,
  type BufferLike,
  type BufferSourceLike,
  type ContextLike,
  type Engine,
  type EngineEvent,
  type EngineSource,
  type BiquadLike,
  type GainNodeLike,
} from './engine'
import { BUILT_IN_PRESETS, EQ_BANDS, peakDb } from './eq'
import { NativeEngine, type EnginePlugin } from './native-engine'
import { QueuePlayer, type PlayerApi, type SavedPlayer, type StreamInfo } from './player'
import * as Q from './queue'
import { ListenTracker, playThreshold, replayGainFactor, shortSource } from './rules'
import type { NativeCast, NativeState } from '@/lib/platform'

const track = (id: number, duration = 200): Q.PlayableTrack => ({
  id,
  title: `Song ${id}`,
  file_name: `${id}.flac`,
  artist: 'Artist',
  album: 'Album',
  album_id: 1,
  duration,
  has_art: false,
  format: 'flac',
})
const ids = (q: Q.QueueState) => q.items.map((i) => i.track.id)
const seeded = () => {
  let s = 42
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
}

// --- queue model ------------------------------------------------------------------------------

describe('queue', () => {
  it('adds, inserts next, removes and moves', () => {
    let q = Q.setQueue(Q.emptyQueue, [track(1), track(2), track(3)], 1)
    expect(Q.current(q)?.track.id).toBe(2)
    q = Q.playNext(q, [track(9)])
    expect(ids(q)).toEqual([1, 2, 9, 3])
    q = Q.add(q, [track(4)])
    expect(ids(q)).toEqual([1, 2, 9, 3, 4])
    q = Q.move(q, q.items[0].key, 4)
    expect(ids(q)).toEqual([2, 9, 3, 4, 1])
    expect(Q.current(q)?.track.id).toBe(2) // still the current one
    q = Q.remove(q, [q.items[0].key])
    expect(Q.current(q)?.track.id).toBe(9) // the next one becomes current
    q = Q.clear(q)
    expect(q.index).toBe(-1)
  })

  it('repeats and stops at the end', () => {
    let q = Q.setQueue(Q.emptyQueue, [track(1), track(2)], 1)
    expect(Q.advance(q)).toBeNull()
    q = Q.setRepeat(q, 'all')
    expect(Q.current(Q.advance(q) as Q.QueueState)?.track.id).toBe(1)
    q = Q.setRepeat(q, 'one')
    expect(Q.current(Q.advance(q) as Q.QueueState)?.track.id).toBe(2)
    // Next by the user moves on even with repeat one.
    expect(Q.current(Q.next(q) as Q.QueueState)?.track.id).toBe(1)
    expect(Q.previous(Q.setRepeat(Q.jump(q, q.items[0].key), 'off')).index).toBe(0)
  })

  it('lists what plays next, wrapping round with repeat', () => {
    const q = Q.setQueue(Q.emptyQueue, [track(1), track(2), track(3)], 1)
    const next = (s: Q.QueueState, n: number) => Q.upcoming(s, n).map((i) => i.track.id)
    expect(next(q, 5)).toEqual([3])
    expect(next(Q.setRepeat(q, 'all'), 5)).toEqual([3, 1, 2, 3, 1])
    expect(next(Q.setRepeat(q, 'one'), 2)).toEqual([2, 2])
    expect(next(Q.emptyQueue, 5)).toEqual([])
  })

  it('shuffles with the current track first and restores the order', () => {
    const tracks = Array.from({ length: 10 }, (_, i) => track(i + 1))
    let q = Q.setQueue(Q.emptyQueue, tracks, 3)
    q = Q.setShuffle(q, true, seeded())
    expect(Q.current(q)?.track.id).toBe(4)
    expect(q.index).toBe(0)
    expect([...ids(q)].sort((a, b) => a - b)).toEqual(tracks.map((t) => t.id))
    expect(ids(q)).not.toEqual([4, 1, 2, 3, 5, 6, 7, 8, 9, 10])
    q = Q.add(q, [track(11)])
    q = Q.setShuffle(q, false)
    expect(ids(q)).toEqual([...tracks.map((t) => t.id), 11])
    expect(Q.current(q)?.track.id).toBe(4)
  })
})

// --- rules ------------------------------------------------------------------------------------

describe('rules', () => {
  it('counts a play after half the track or four minutes, not seeks', () => {
    expect(playThreshold(200)).toBe(100)
    expect(playThreshold(3600)).toBe(240)
    const t = new ListenTracker(1, 10)
    let reported = 0
    for (let p = 0; p <= 4; p += 0.25) if (t.tick(p)) reported++
    expect(t.isSkip()).toBe(true)
    t.reset()
    t.tick(9) // seek forward: not listening time
    expect(t.listened).toBeCloseTo(4)
    for (let p = 9; p <= 10; p += 0.25) if (t.tick(p)) reported++
    expect(reported).toBe(1)
    expect(t.isSkip()).toBe(false)
  })

  it('computes ReplayGain', () => {
    const tags = { track_gain: -6, track_peak: 0.5, album_gain: -8, album_peak: 0.9 }
    const s = { mode: 'track' as const, preamp: 0, preventClipping: true }
    expect(replayGainFactor(tags, s)).toBeCloseTo(10 ** (-6 / 20)) // 0.501
    expect(replayGainFactor(tags, { ...s, mode: 'album' })).toBeCloseTo(10 ** (-8 / 20))
    expect(replayGainFactor(tags, { ...s, mode: 'off' })).toBe(1)
    // +12 dB preamp would clip a 0.5 peak: limited to 1/peak.
    expect(replayGainFactor(tags, { ...s, preamp: 12 })).toBeCloseTo(2)
    expect(replayGainFactor(tags, { ...s, preamp: 12, preventClipping: false })).toBeCloseTo(10 ** (6 / 20))
    // Album mode falls back to track values; no tags means unity.
    expect(replayGainFactor({ ...tags, album_gain: null }, { ...s, mode: 'album' })).toBeCloseTo(0.501, 3)
    expect(replayGainFactor(null, s)).toBe(1)
  })
})

// --- player against a fake engine -------------------------------------------------------------

class FakeEngine implements Engine {
  loads: { src: EngineSource; autoplay: boolean; startAt?: number }[] = []
  next: EngineSource | null = null
  position = 0
  private handler: ((e: EngineEvent) => void) | null = null
  load = vi.fn(async (src: EngineSource, opts: { autoplay: boolean; startAt?: number }) => {
    this.loads.push({ src, ...opts })
    this.emit({ type: 'status', status: opts.autoplay ? 'playing' : 'paused' })
  })
  setNext = vi.fn((src: EngineSource | null) => void (this.next = src))
  play = vi.fn(async () => this.emit({ type: 'status', status: 'playing' }))
  pause = vi.fn(() => this.emit({ type: 'status', status: 'paused' }))
  stop = vi.fn(() => this.emit({ type: 'status', status: 'stopped' }))
  seek = vi.fn()
  setGain = vi.fn()
  setVolume = vi.fn()
  setMuted = vi.fn()
  setEqualizer = vi.fn()
  listen(h: (e: EngineEvent) => void) {
    this.handler = h
    return () => {}
  }
  emit(e: EngineEvent) {
    this.handler?.(e)
  }
}

/** The Kotlin plugin as the native engine sees it: it records calls and sends engine events. */
class FakePlugin implements EnginePlugin {
  loads: { src: EngineSource; autoplay: boolean; startAt?: number }[] = []
  next: EngineSource | null = null
  volume = 1
  state: NativeState = { key: null, position: 0, status: 'stopped' }
  later: EngineSource[] = []
  castState: NativeCast = { state: 'not-connected', device: null }
  private handler: ((e: EngineEvent) => void) | null = null
  private castHandler: ((e: NativeCast) => void) | null = null
  getCast = async () => this.castState
  getState = async () => this.state
  loadSource = async (o: { source: EngineSource; autoplay: boolean; startAt: number }) => {
    this.loads.push({ src: o.source, autoplay: o.autoplay, startAt: o.startAt })
    this.next = null
    this.later = []
    this.emit({ type: 'status', status: o.autoplay ? 'playing' : 'paused' })
  }
  after: string | null = null
  setNext = async (o: { source: EngineSource | null; later: EngineSource[]; after: string | null }) => {
    this.next = o.source
    this.later = o.later
    this.after = o.after
  }
  play = async () => this.emit({ type: 'status', status: 'playing' })
  pause = async () => this.emit({ type: 'status', status: 'paused' })
  stop = async () => this.emit({ type: 'status', status: 'stopped' })
  seek = async () => {}
  setGain = async () => {}
  setVolume = async (o: { volume: number }) => void (this.volume = o.volume)
  eq: { preamp: number; gains: number[] } | null = null
  setEqualizer = async (o: { curve: { preamp: number; gains: number[] } | null }) => void (this.eq = o.curve)
  addListener = async (event: 'engine' | 'cast', h: (e: never) => void) => {
    if (event === 'cast') this.castHandler = h as (e: NativeCast) => void
    else this.handler = h as (e: EngineEvent) => void
    return { remove: async () => {} }
  }
  emit(e: EngineEvent) {
    this.handler?.(e)
  }
  cast(state: NativeCast['state']) {
    this.castHandler?.({ state, device: null })
  }
}

/** What the player tests look at, for either engine. */
interface Rig {
  engine: Engine
  readonly loads: { src: EngineSource; autoplay: boolean; startAt?: number }[]
  readonly next: EngineSource | null
  emit(e: EngineEvent): void
  setVolume: Engine['setVolume']
}

function fakeRig(): Rig {
  const engine = new FakeEngine()
  return {
    engine,
    get loads() {
      return engine.loads
    },
    get next() {
      return engine.next
    },
    emit: (e) => engine.emit(e),
    setVolume: engine.setVolume,
  }
}

function nativeRig(): Rig {
  const plugin = new FakePlugin()
  const engine = new NativeEngine(plugin)
  const setVolume = vi.spyOn(engine, 'setVolume')
  return {
    engine,
    get loads() {
      return plugin.loads
    },
    get next() {
      return plugin.next
    },
    emit: (e) => plugin.emit(e),
    setVolume,
  }
}

const streamOf = async (id: number): Promise<StreamInfo> => ({
  url: `/api/stream/${id}?sig`,
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
  duration: 200,
  source: { transcoded: false, label: 'Original · FLAC 16/44.1' },
  replaygain: { track_gain: -6, track_peak: 0.9, album_gain: null, album_peak: null },
})

function setupWith(makeRig: () => Rig, saved: SavedPlayer | null = null) {
  const engine = makeRig()
  const reports: [number, string, number][] = []
  const api: PlayerApi = {
    streamInfo: streamOf,
    reportPlay: async (id, kind, seconds) => void reports.push([id, kind, seconds]),
  }
  let stored = saved
  const storage = { load: () => stored, save: (s: SavedPlayer) => void (stored = s) }
  const player = new QueuePlayer(engine.engine, api, storage, seeded())
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return { engine, player, api, reports, flush, stored: () => stored }
}

// The same queue tests run against a fake engine and against the native engine bridge (T10.3).
describe.each([
  ['fake web engine', fakeRig],
  ['native engine bridge', nativeRig],
])('QueuePlayer with %s', (_name, makeRig) => {
  const setup = (saved: SavedPlayer | null = null) => setupWith(makeRig, saved)

  it('ignores being told twice that it moved on, but follows a repeat', async () => {
    const { engine, player, flush } = setup()
    await player.playTracks([track(1), track(2), track(3)])
    await flush()
    const second = engine.next?.key as string
    engine.emit({ type: 'advanced', key: second })
    engine.emit({ type: 'time', position: 42 })
    engine.emit({ type: 'advanced', key: second })
    expect(player.getState().position).toBe(42)
    player.setRepeat('one')
    engine.emit({ type: 'advanced', key: second })
    expect(player.getState().position).toBe(0)
  })

  it('goes on with similar tracks when the queue runs out', async () => {
    const { engine, player, api, flush, stored } = setup()
    let n = 100
    const similar = vi.fn<NonNullable<PlayerApi['similar']>>(async () =>
      Array.from({ length: 25 }, () => track(n++)),
    )
    api.similar = similar
    await player.playTracks([track(1), track(2)])
    await flush()
    expect(similar).not.toHaveBeenCalled() // off until asked for
    player.setAutoDj(true)
    await flush()
    expect(similar).toHaveBeenCalledTimes(1)
    expect(similar.mock.calls[0]).toMatchObject([{ track_ids: [1, 2] }, [1, 2]])
    expect(ids(player.getState().queue)).toHaveLength(27)
    expect(engine.next?.trackId).toBe(2)
    expect(stored()?.autoDj).toBe(true)
    // The user's own tracks go before Auto-DJ's, which are picked anew.
    player.add([track(3)])
    await flush()
    expect(ids(player.getState().queue).slice(0, 4)).toEqual([1, 2, 3, 125])
    player.setAutoDj(false)
    expect(ids(player.getState().queue)).toEqual([1, 2, 3])
    await flush()
    expect(similar).toHaveBeenCalledTimes(2)
  })

  it('crossfades between albums, never within one', async () => {
    const { engine, player, flush } = setup()
    player.setCrossfade(6)
    await player.playTracks([track(1), track(2), { ...track(3), album_id: 2 }])
    await flush()
    expect(engine.next?.fade).toBeUndefined() // the same album
    engine.emit({ type: 'advanced', key: engine.next?.key as string })
    await flush()
    expect(engine.next).toMatchObject({ trackId: 3, fade: 6 })
    player.setCrossfade(0)
    await flush()
    expect(engine.next?.fade).toBeUndefined()
  })

  it('plays similar tracks from a track, a genre, or the one playing now', async () => {
    const { engine, player, api, flush } = setup()
    let n = 100
    const similar = vi.fn<NonNullable<PlayerApi['similar']>>(async () =>
      Array.from({ length: 25 }, () => track(n++)),
    )
    api.similar = similar
    await player.playSimilar({ label: 'House', genre: 'House' })
    await flush()
    expect(engine.loads[0].src.trackId).toBe(100)
    const keep = player.getState().queue.items[22].key // three left: the same genre again
    await player.jumpTo(keep)
    await flush()
    expect(similar.mock.lastCall?.[0]).toMatchObject({ genre: 'House', track_ids: undefined })
    // From the track that plays: it carries on, and only what follows changes.
    const loads = engine.loads.length
    await player.playSimilar({ label: 'like it', track_ids: [122] }, track(122))
    await flush()
    expect(engine.loads).toHaveLength(loads)
    expect(Q.current(player.getState().queue)?.track.id).toBe(122)
    expect(player.getState().queue.items[player.getState().queue.index + 1].track.id).toBeGreaterThan(149)
    // Playing something else ends it.
    await player.playTracks([track(1)])
    await flush()
    expect(player.getState().dj).toBeNull()
    expect(ids(player.getState().queue)).toEqual([1])
  })

  it('plays, preloads the next track and follows gapless advances', async () => {
    const { engine, player, flush } = setup()
    await player.playTracks([track(1), track(2), track(3)])
    await flush()
    expect(engine.loads[0].src).toMatchObject({ trackId: 1, url: '/api/stream/1?sig' })
    expect(engine.loads[0].src.gain).toBeCloseTo(10 ** (-6 / 20))
    expect(player.getState().source?.label).toBe('Original · FLAC 16/44.1')
    expect(engine.next?.trackId).toBe(2)
    engine.emit({ type: 'advanced', key: engine.next?.key as string })
    await flush()
    expect(Q.current(player.getState().queue)?.track.id).toBe(2)
    expect(engine.loads).toHaveLength(1) // no reload: the engine already plays it
    expect(engine.next?.trackId).toBe(3)
    engine.emit({ type: 'advanced', key: engine.next?.key as string })
    await flush()
    expect(engine.next).toBeNull() // end of the queue
    engine.emit({ type: 'ended' })
    expect(player.getState().status).toBe('stopped')
  })

  it('asks for new stream links after the transcode settings change', async () => {
    const { engine, player, api, flush } = setup()
    const spy = vi.spyOn(api, 'streamInfo')
    await player.playTracks([track(1), track(2)])
    await flush()
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1, 2]) // current, then the preload
    player.reloadStreams()
    await flush()
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1, 2, 2]) // only the next track again
    expect(engine.next?.trackId).toBe(2)
    expect(engine.loads).toHaveLength(1) // the playing track carries on
  })

  it('reports plays and skips', async () => {
    const { engine, player, reports, flush } = setup()
    await player.playTracks([track(1, 10), track(2, 10)])
    for (let p = 0; p <= 6; p += 0.25) engine.emit({ type: 'time', position: p })
    await player.next()
    for (let p = 0; p <= 2; p += 0.25) engine.emit({ type: 'time', position: p })
    await player.previous() // within 3 s: back to track 1, so track 2 was skipped
    await flush()
    expect(reports).toEqual([
      [1, 'play', 5],
      [2, 'skip', 2],
    ])
  })

  it('stops the old track when the next one cannot start, and counts nothing for it', async () => {
    const { engine, player, api, reports, flush } = setup()
    await player.playTracks([track(1, 10), track(2, 10)])
    await flush()
    api.streamInfo = async () => Promise.reject(new Error('The file is gone.'))
    player.reloadStreams()
    const stop = vi.spyOn(engine.engine, 'stop')
    const going = player.next()
    engine.emit({ type: 'time', position: 7 }) // the old one, while the link is fetched
    expect(player.getState().position).toBe(0)
    await going
    expect(stop).toHaveBeenCalledOnce()
    expect(player.getState()).toMatchObject({ status: 'stopped', error: 'The file is gone.' })
    for (let p = 0; p <= 9; p += 0.25) engine.emit({ type: 'time', position: p })
    expect(reports.filter(([id]) => id === 2)).toEqual([])
    api.streamInfo = streamOf
    await player.play()
    expect(engine.loads.at(-1)?.src.trackId).toBe(2)
  })

  it('does not start a track paused while its link was fetched, as a station does', async () => {
    const { engine, player, flush } = setup()
    const going = player.playTracks([track(1)])
    player.pause()
    expect(player.getState().status).not.toBe('loading')
    await going
    await flush()
    expect(engine.loads).toHaveLength(0)
    await player.play()
    expect(engine.loads).toHaveLength(1)
  })

  it('keeps the queue and position across reloads', async () => {
    const first = setup()
    await first.player.playTracks([track(1), track(2)], 1)
    first.engine.emit({ type: 'time', position: 42 })
    first.player.pause()
    const saved = first.stored()
    expect(saved?.position).toBe(42)

    const second = setup(saved)
    expect(Q.current(second.player.getState().queue)?.track.id).toBe(2)
    expect(second.player.getState().position).toBe(42)
    await second.player.play()
    expect(second.engine.loads[0]).toMatchObject({ autoplay: true, startAt: 42 })
  })

  it('stops after the track for the sleep timer, with the next one ready but silent', async () => {
    const { engine, player, flush } = setup()
    await player.playTracks([track(1), track(2), track(3)])
    await flush()
    player.setStopAfter(true)
    expect(engine.next).toBeNull() // so it stops by itself, also while this page sleeps
    engine.emit({ type: 'ended' })
    await flush()
    expect(engine.loads.at(-1)).toMatchObject({ src: { trackId: 2 }, autoplay: false })
    expect(player.getState().stopAfter).toBe(false)
    expect(engine.next?.trackId).toBe(3) // over: the next track ends as usual
    player.setStopAfter(true)
    player.setStopAfter(false)
    await flush()
    expect(engine.next?.trackId).toBe(3)
  })

  it('removing the current track moves on; volume and repeat reach the engine', async () => {
    const { engine, player, flush } = setup()
    await player.playTracks([track(1), track(2)])
    player.setVolume(0.5)
    expect(engine.setVolume).toHaveBeenLastCalledWith(0.5)
    player.setRepeat('all')
    await flush()
    player.remove([player.getState().queue.items[0].key])
    await flush()
    expect(engine.loads.at(-1)?.src.trackId).toBe(2)
    expect(engine.next?.trackId).toBe(2) // repeat all with one track: itself
  })
})

describe('NativeEngine', () => {
  it('shapes the volume, tracks the position and passes track details to the plugin', async () => {
    const { engine, player, flush } = setupWith(nativeRig)
    const plugin = (engine.engine as unknown as { plugin: FakePlugin }).plugin
    player.setVolume(0.5)
    expect(plugin.volume).toBeCloseTo(0.25)
    player.setMuted(true)
    expect(plugin.volume).toBe(0)
    await player.playTracks([track(7)])
    await flush()
    expect(plugin.loads[0].src.meta).toEqual({
      title: 'Song 7',
      artist: 'Artist',
      album: 'Album',
      artTrackId: null,
      badge: null,
      artUrl: null,
    })
    plugin.emit({ type: 'time', position: 12.5 })
    expect(engine.engine.position).toBe(12.5)
  })

  it('asks again for a link that was lost, and meanwhile holds what it has', async () => {
    const { engine, player, api, flush } = setupWith(nativeRig)
    const plugin = (engine.engine as unknown as { plugin: FakePlugin }).plugin
    const held = () => [plugin.next, ...plugin.later].map((s) => s?.trackId)
    let lost = 0
    let answer = () => {}
    api.streamInfo = async (id) => {
      if (id === 2 && lost++ === 0) throw new ApiError('Couldn’t reach the server.', 0)
      if (id === 4) await new Promise<void>((r) => (answer = r)) // slow: the phone may sleep before it is here
      return streamOf(id)
    }
    await player.playTracks([1, 2, 3, 4, 5].map((n) => track(n)))
    await vi.waitFor(() => expect(held()).toEqual([2, 3]), { timeout: 4000 })
    answer()
    await flush()
    expect(held()).toEqual([2, 3, 4, 5])
  })

  it('holds twenty tracks ahead, on the phone and on a Chromecast, and tops them up', async () => {
    const { engine, player, api, flush } = setupWith(nativeRig)
    const plugin = (engine.engine as unknown as { plugin: FakePlugin }).plugin
    const held = () => [plugin.next, ...plugin.later].map((s) => s?.trackId)
    await player.playTracks(Array.from({ length: 30 }, (_, i) => track(i + 1)))
    await flush()
    expect(held()).toEqual(Array.from({ length: 20 }, (_, i) => i + 2)) // not one: the web app sleeps
    expect(plugin.after).toBe(plugin.loads[0].src.key)

    const links = vi.spyOn(api, 'streamInfo')
    plugin.cast('connecting')
    plugin.cast('connected')
    await flush()
    expect(held()).toEqual(Array.from({ length: 20 }, (_, i) => i + 2))
    expect(links).toHaveBeenCalledWith(2) // asked again: a link made for the phone may not do

    // The phone slept through two tracks, then heard about the third.
    links.mockClear()
    const third = plugin.later[1].key
    plugin.emit({ type: 'advanced', key: third })
    await flush()
    expect(plugin.after).toBe(third)
    expect(Q.current(player.getState().queue)?.track.id).toBe(4)
    expect(held()).toEqual(Array.from({ length: 20 }, (_, i) => i + 5))
    expect(links.mock.calls.flat()).toEqual([22, 23, 24]) // the rest are known

    // One track has no link: the ones before it still play.
    links.mockImplementation((id) => (id === 26 ? Promise.reject(new Error('gone')) : streamOf(id)))
    plugin.emit({ type: 'advanced', key: plugin.next?.key as string })
    await flush()
    expect(held()).toEqual(Array.from({ length: 20 }, (_, i) => i + 6))
    plugin.emit({ type: 'advanced', key: plugin.next?.key as string })
    await flush()
    expect(held().at(-1)).toBe(25)

    plugin.cast('connecting') // the connection drops for a moment: keep them
    await flush()
    expect(plugin.later.length).toBeGreaterThan(1)
    links.mockClear()
    plugin.cast('not-connected')
    await flush()
    expect(links).toHaveBeenCalledWith(7) // back on the phone: downloads may play again
  })

  it('loads the item again when the plugin holds something else (radio on a Chromecast)', async () => {
    const { engine, player, flush } = setupWith(nativeRig)
    const plugin = (engine.engine as unknown as { plugin: FakePlugin }).plugin
    await player.playTracks([track(7), track(8)])
    await flush()
    plugin.emit({ type: 'time', position: 30 })
    player.pause()
    plugin.play = () => Promise.reject(new Error('not loaded'))
    await player.play()
    expect(plugin.loads).toHaveLength(2)
    expect(plugin.loads[1]).toMatchObject({ autoplay: true, startAt: 30 })
    await flush()
    expect(plugin.next?.trackId).toBe(8) // and what comes after it
  })
})

// --- Web Audio engine: gapless scheduling with a fake context ----------------------------------

class FakeNode implements BufferSourceLike {
  buffer: BufferLike | null = null
  onended: (() => void) | null = null
  started: { when: number; offset: number } | null = null
  stopped = false
  connect() {
    return undefined
  }
  disconnect() {}
  start(when = 0, offset = 0) {
    this.started = { when, offset }
  }
  stop() {
    this.stopped = true
  }
}

class FakeContext implements ContextLike {
  currentTime = 10
  state = 'running'
  destination = { connect: () => undefined, disconnect: () => {} }
  nodes: FakeNode[] = []
  gains: GainNodeLike[] = []
  /** The crossfades asked for: [start, duration, rising]. */
  fades: [number, number, boolean][] = []
  createGain() {
    const gain = {
      value: 1,
      setValueCurveAtTime: (v: Float32Array, at: number, d: number) =>
        void this.fades.push([at, d, v[0] < v[1]]),
      cancelScheduledValues: () => void (this.fades = []),
    }
    const g = { gain, connect: () => undefined, disconnect: () => {} }
    this.gains.push(g)
    return g
  }
  filters: BiquadLike[] = []
  createBiquadFilter() {
    const b: BiquadLike = {
      type: 'peaking',
      frequency: { value: 0 },
      Q: { value: 0 },
      gain: { value: 0 },
      connect: () => undefined,
      disconnect: () => {},
    }
    this.filters.push(b)
    return b
  }
  createBufferSource() {
    const n = new FakeNode()
    this.nodes.push(n)
    return n
  }
  createMediaElementSource() {
    return { connect: () => undefined, disconnect: () => {} }
  }
  async decodeAudioData(data: ArrayBuffer) {
    return { duration: new DataView(data).getFloat64(0) }
  }
  async resume() {}
}

describe('WebAudioEngine', () => {
  it('starts the next track on the sample the current one ends (gapless)', async () => {
    const ctx = new FakeContext()
    const durations: Record<string, number> = { a: 61.25, b: 42.5, c: 30 }
    const engine = new WebAudioEngine({
      createContext: () => ctx,
      fetchBytes: async (url) => {
        const buf = new ArrayBuffer(8)
        new DataView(buf).setFloat64(0, durations[url])
        return buf
      },
      createAudio: () => {
        throw new Error('not used')
      },
      setInterval: () => 1,
      clearInterval: () => {},
    })
    const events: EngineEvent[] = []
    engine.listen((e) => events.push(e))
    const src = (key: string, gain = 1): EngineSource => ({
      key,
      trackId: key.charCodeAt(0),
      url: key,
      duration: durations[key],
      gain,
    })
    await engine.load(src('a', 0.5), { autoplay: true })
    const [a] = ctx.nodes
    expect(a.started).toEqual({ when: 10.05, offset: 0 })
    expect(ctx.gains[1].gain.value).toBe(0.5) // [0] is the master gain

    engine.setNext(src('b'))
    await new Promise((r) => setTimeout(r, 0))
    const b = ctx.nodes[1]
    expect(b.started?.when).toBeCloseTo(10.05 + 61.25, 9) // no gap, no overlap

    ctx.currentTime = 71.4
    a.onended?.()
    expect(events.at(-1)).toEqual({ type: 'advanced', key: 'b' })
    expect(engine.position).toBeCloseTo(71.4 - 71.3, 9)

    // Seeking reschedules the following track from the new end.
    engine.setNext(src('c'))
    await new Promise((r) => setTimeout(r, 0))
    engine.seek(40)
    const b2 = ctx.nodes.at(-1) as FakeNode
    expect(b2.started).toEqual({ when: 71.45, offset: 40 })
    expect((ctx.nodes.at(-2) as FakeNode).stopped).toBe(true) // the old schedule is cancelled
    await new Promise((r) => setTimeout(r, 0))
    const c = ctx.nodes.at(-1) as FakeNode
    expect(c.started?.when).toBeCloseTo(71.45 + 2.5, 9)
  })

  it('crossfades: the next track starts early and is the current one from then on', async () => {
    const ctx = new FakeContext()
    let tick = () => {}
    const engine = new WebAudioEngine({
      createContext: () => ctx,
      fetchBytes: async () => {
        const buf = new ArrayBuffer(8)
        new DataView(buf).setFloat64(0, 60)
        return buf
      },
      createAudio: () => {
        throw new Error('not used')
      },
      setInterval: (fn) => {
        tick = fn
        return 1
      },
      clearInterval: () => {},
    })
    const events: EngineEvent[] = []
    engine.listen((e) => events.push(e))
    const src = (key: string, fade?: number): EngineSource => ({
      key,
      trackId: key.charCodeAt(0),
      url: key,
      duration: 60,
      gain: 1,
      fade,
    })
    await engine.load(src('a'), { autoplay: true }) // plays from 10.05 to 70.05
    engine.setNext(src('b', 6))
    await new Promise((r) => setTimeout(r, 0))
    const [a, b] = ctx.nodes
    expect(b.started?.when).toBeCloseTo(64.05, 9)
    expect(ctx.fades.map(([at, d, up]) => [+at.toFixed(2), +d.toFixed(2), up])).toEqual([
      [64.05, 6, true],
      [64.05, 6, false],
    ])
    ctx.currentTime = 64
    tick()
    expect(events.at(-1)?.type).toBe('time') // not yet
    ctx.currentTime = 65.05
    tick()
    expect(events.find((e) => e.type === 'advanced')).toEqual({ type: 'advanced', key: 'b' })
    expect(engine.position).toBeCloseTo(1, 9)
    expect(a.stopped).toBe(false) // still fading out
    // The end of the old one says nothing more.
    const n = events.length
    a.onended?.()
    expect(events).toHaveLength(n)
    expect(engine.position).toBeCloseTo(1, 9)

    // Paused in the middle of a fade: both stop, and it goes on at full volume.
    engine.setNext(src('c', 6))
    await new Promise((r) => setTimeout(r, 0))
    ctx.currentTime = 64.05 + 55
    tick()
    engine.pause()
    expect(b.stopped).toBe(true)
    expect(ctx.nodes[2].stopped).toBe(true)
    expect(ctx.fades).toEqual([])
    expect(engine.position).toBeCloseTo(1, 9)
  })

  it('stays quiet when paused while a track is still loading, until Play', async () => {
    const ctx = new FakeContext()
    let arrive: (b: ArrayBuffer) => void = () => {}
    const engine = new WebAudioEngine({
      createContext: () => ctx,
      fetchBytes: () => new Promise<ArrayBuffer>((r) => (arrive = r)),
      createAudio: () => {
        throw new Error('not used')
      },
      setInterval: () => 1,
      clearInterval: () => {},
    })
    const events: EngineEvent[] = []
    engine.listen((e) => events.push(e))
    const src: EngineSource = { key: 'a', trackId: 1, url: 'a', duration: 30, gain: 1 }
    const loading = engine.load(src, { autoplay: true })
    await new Promise((r) => setTimeout(r, 0))
    engine.pause()
    const bytes = new ArrayBuffer(8)
    new DataView(bytes).setFloat64(0, 30)
    arrive(bytes)
    await loading
    expect(ctx.nodes.filter((n) => n.started)).toHaveLength(0)
    expect(events.at(-1)).toEqual({ type: 'status', status: 'paused' })
    await engine.play()
    expect(ctx.nodes.filter((n) => n.started)).toHaveLength(1)
  })
})

describe('QueuePlayer with the native engine (T11.1)', () => {
  it('takes up what the native player is already playing instead of starting it again', async () => {
    const plugin = new FakePlugin()
    const first = setupWith(() => ({ ...nativeRig(), engine: new NativeEngine(plugin) }))
    await first.player.playTracks([track(1), track(2), track(3)])
    const saved = first.stored()
    const key2 = saved?.queue.items[1].key ?? ''

    // The web view is gone; the service played on into track 2. A new web view starts.
    const again = new FakePlugin()
    again.state = { key: key2, position: 42, status: 'playing' }
    const rig = setupWith(() => ({ ...nativeRig(), engine: new NativeEngine(again) }), saved)
    await rig.flush()
    const s = rig.player.getState()
    expect(Q.current(s.queue)?.key).toBe(key2)
    expect(s.status).toBe('playing')
    expect(s.position).toBe(42)
    expect(again.loads).toEqual([]) // not restarted
    expect(again.next?.trackId).toBe(3)
  })

  it('ignores a native item that is not in the queue', async () => {
    const again = new FakePlugin()
    again.state = { key: 'gone', position: 5, status: 'playing' }
    const rig = setupWith(() => ({ ...nativeRig(), engine: new NativeEngine(again) }))
    await rig.flush()
    expect(rig.player.getState().status).toBe('stopped')
  })

  it('"previous" from the notification or the car moves the queue back', async () => {
    const plugin = new FakePlugin()
    const { player, flush } = setupWith(() => ({ ...nativeRig(), engine: new NativeEngine(plugin) }))
    await player.playTracks([track(1), track(2)], 1)
    plugin.emit({ type: 'remote', action: 'previous' })
    await flush()
    expect(Q.current(player.getState().queue)?.track.id).toBe(1)
    expect(plugin.loads.at(-1)?.src.trackId).toBe(1)
  })
})

describe('activeLine', () => {
  const lines = [{ time_ms: 1000 }, { time_ms: 2000 }, { time_ms: 5000 }]
  it('finds the line playing at a time', () => {
    expect(activeLine(lines, 0)).toBe(-1)
    expect(activeLine(lines, 1000)).toBe(0)
    expect(activeLine(lines, 4999)).toBe(1)
    expect(activeLine(lines, 99999)).toBe(2)
    expect(activeLine([], 10)).toBe(-1)
  })
})

describe('equalizer (M14)', () => {
  const rock = BUILT_IN_PRESETS[4] // Rock

  it('reaches the native engine with clipping protection and stays on the device', () => {
    const { engine, player, stored } = setupWith(nativeRig)
    const plugin = (engine.engine as unknown as { plugin: FakePlugin }).plugin
    expect(plugin.eq).toBeNull() // off by default
    player.setEqualizer({ ...rock, enabled: true, preset: 'Rock' })
    expect(plugin.eq?.gains).toEqual(rock.gains)
    expect(plugin.eq?.preamp).toBeCloseTo(-peakDb(rock.gains), 9)
    expect(stored()?.equalizer).toMatchObject({ enabled: true, preset: 'Rock' })

    const again = setupWith(nativeRig, stored())
    const plugin2 = (again.engine.engine as unknown as { plugin: FakePlugin }).plugin
    expect(plugin2.eq?.gains).toEqual(rock.gains)
    again.player.setEqualizer({ ...again.player.getState().equalizer, enabled: false })
    expect(plugin2.eq).toBeNull()
  })

  it('sets the Web Audio filters and folds the preamp into the master gain', async () => {
    const ctx = new FakeContext()
    const engine = new WebAudioEngine({
      createContext: () => ctx,
      fetchBytes: async () => {
        const buf = new ArrayBuffer(8)
        new DataView(buf).setFloat64(0, 30)
        return buf
      },
      createAudio: () => {
        throw new Error('not used')
      },
      setInterval: () => 1,
      clearInterval: () => {},
    })
    engine.setVolume(0.5)
    engine.setEqualizer({ preamp: -6, gains: rock.gains })
    await engine.load({ key: 'a', trackId: 1, url: 'a', duration: 30, gain: 1 }, { autoplay: false })
    expect(ctx.filters.map((f) => f.type)).toEqual([
      'lowshelf',
      ...Array<string>(8).fill('peaking'),
      'highshelf',
    ])
    expect(ctx.filters.map((f) => f.frequency.value)).toEqual([...EQ_BANDS])
    expect(ctx.filters.map((f) => f.gain.value)).toEqual(rock.gains)
    expect(ctx.gains[0].gain.value).toBeCloseTo(0.25 * 10 ** (-6 / 20), 9)
    engine.setEqualizer(null)
    expect(ctx.filters.every((f) => f.gain.value === 0)).toBe(true)
    expect(ctx.gains[0].gain.value).toBe(0.25)
  })
})

it('the short format tag keeps the quality, and always says when it is transcoded', () => {
  expect(shortSource('Original · FLAC 16/44.1')).toBe('FLAC 16/44.1')
  expect(shortSource('Transcoded · FLAC → Opus 160 kbps')).toBe('Transcoded · Opus')
})
