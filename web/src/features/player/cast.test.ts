import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CastEngine,
  cast,
  castEnabled,
  startCasting,
  toggleCast,
  type CastSdk,
  type RemotePlayer,
} from './cast'
import type { Engine, EngineEvent, EngineSource } from './engine'

/** The local engine: records calls and sends events. */
function localEngine() {
  let handler: ((e: EngineEvent) => void) | null = null
  const engine = {
    position: 0,
    load: vi.fn(async (_src: EngineSource, o: { autoplay: boolean }) =>
      handler?.({ type: 'status', status: o.autoplay ? 'playing' : 'paused' }),
    ),
    setNext: vi.fn(),
    play: vi.fn(async () => handler?.({ type: 'status', status: 'playing' })),
    pause: vi.fn(() => handler?.({ type: 'status', status: 'paused' })),
    stop: vi.fn(),
    seek: vi.fn(),
    setGain: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setEqualizer: vi.fn(),
    listen(h: (e: EngineEvent) => void) {
      handler = h
      return () => undefined
    },
  } satisfies Engine
  return engine
}

interface Req {
  autoplay: boolean
  currentTime: number
  media: {
    contentId: string
    contentType: string
    streamType: string
    duration: number | null
    metadata: Record<string, unknown>
  }
}

/** window.cast and window.chrome as the Cast Web Sender SDK sets them up. */
function fakeSdk() {
  const ctxHandlers: Record<string, () => void> = {}
  const playerHandlers: Record<string, () => void> = {}
  const loads: Req[] = []
  const mediaSession = { idleReason: null as string | null }
  let state = 'NOT_CONNECTED'
  const session = {
    loadMedia: vi.fn(async (req: unknown) => void loads.push(req as Req)),
    getMediaSession: () => mediaSession,
    getCastDevice: () => ({ friendlyName: 'Living Room TV' }),
  }
  let current: typeof session | null = null
  const ctx = {
    setOptions: vi.fn(),
    addEventListener: (t: string, h: () => void) => void (ctxHandlers[t] = h),
    getCastState: () => state,
    getCurrentSession: () => current,
    requestSession: vi.fn(async () => undefined),
    endCurrentSession: vi.fn(),
  }
  const remote: RemotePlayer = {
    isConnected: false,
    isPaused: false,
    isMuted: false,
    currentTime: 0,
    volumeLevel: 1,
    playerState: null,
  }
  const controller = {
    addEventListener: (t: string, h: () => void) => void (playerHandlers[t] = h),
    playOrPause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolumeLevel: vi.fn(),
    muteOrUnmute: vi.fn(),
  }
  class MediaInfo {
    streamType = ''
    duration: number | null = null
    metadata: unknown = null
    contentId: string
    contentType: string
    constructor(contentId: string, contentType: string) {
      this.contentId = contentId
      this.contentType = contentType
    }
  }
  class LoadRequest {
    autoplay = true
    currentTime = 0
    media: MediaInfo
    constructor(media: MediaInfo) {
      this.media = media
    }
  }
  const sdk = {
    cast: {
      framework: {
        CastContext: { getInstance: () => ctx },
        CastContextEventType: { CAST_STATE_CHANGED: 'caststatechanged' },
        RemotePlayer: function () {
          return remote
        },
        RemotePlayerController: function () {
          return controller
        },
        RemotePlayerEventType: {
          IS_CONNECTED_CHANGED: 'isConnectedChanged',
          CURRENT_TIME_CHANGED: 'currentTimeChanged',
          PLAYER_STATE_CHANGED: 'playerStateChanged',
        },
      },
    },
    chrome: {
      cast: {
        AutoJoinPolicy: { ORIGIN_SCOPED: 'origin_scoped' },
        Image: class {
          url: string
          constructor(url: string) {
            this.url = url
          }
        },
        media: {
          DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
          MediaInfo,
          MusicTrackMediaMetadata: Object,
          GenericMediaMetadata: Object,
          LoadRequest,
          StreamType: { BUFFERED: 'BUFFERED', LIVE: 'LIVE' },
          IdleReason: { FINISHED: 'FINISHED', ERROR: 'ERROR' },
        },
      },
    },
  } as unknown as CastSdk
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    sdk,
    ctx,
    remote,
    controller,
    loads,
    mediaSession,
    async connect() {
      state = 'CONNECTED'
      current = session
      remote.isConnected = true
      ctxHandlers.caststatechanged()
      playerHandlers.isConnectedChanged()
      await flush()
    },
    disconnect() {
      state = 'NOT_CONNECTED'
      current = null
      remote.isConnected = false
      ctxHandlers.caststatechanged()
      playerHandlers.isConnectedChanged()
    },
    playerState(s: string, idleReason: string | null = null) {
      remote.playerState = s
      mediaSession.idleReason = idleReason
      playerHandlers.playerStateChanged()
    },
    time(t: number) {
      remote.currentTime = t
      playerHandlers.currentTimeChanged()
    },
    flush,
  }
}

const src = (over: Partial<EngineSource> = {}): EngineSource => ({
  key: 'k1',
  trackId: 1,
  url: 'https://krill.example/api/stream/1?u=1&e=2&s=sig&v=opus-160',
  duration: 200,
  gain: 0.5,
  contentType: 'audio/ogg',
  meta: {
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    artTrackId: 1,
    badge: 'Transcoded · FLAC → Opus 160 kbps',
    artUrl: 'https://krill.example/api/art/tracks/1/signed?u=1&e=2&s=sig',
  },
  ...over,
})

function rig() {
  const local = localEngine()
  const engine = new CastEngine(local)
  const events: EngineEvent[] = []
  engine.listen((e) => events.push(e))
  const fake = fakeSdk()
  engine.connect(fake.sdk)
  return { local, engine, events, ...fake }
}

describe('CastEngine', () => {
  it('plays through the local engine until a session starts', async () => {
    const { local, engine, events, ctx } = rig()
    expect(ctx.setOptions).toHaveBeenCalledWith({
      receiverApplicationId: 'CC1AD845',
      autoJoinPolicy: 'origin_scoped',
    })
    expect(cast.get().state).toBe('not-connected')
    await engine.load(src(), { autoplay: true })
    expect(local.load).toHaveBeenCalled()
    engine.seek(10)
    expect(local.seek).toHaveBeenCalledWith(10)
    expect(events).toContainEqual({ type: 'status', status: 'playing' })
  })

  it('hands the playing track to the receiver with signed links and metadata', async () => {
    const { local, engine, events, loads, connect } = rig()
    await engine.load(src(), { autoplay: true })
    local.position = 42
    await connect()
    expect(cast.get()).toEqual({ state: 'connected', device: 'Living Room TV', reason: null })
    expect(local.pause).toHaveBeenCalled()
    expect(loads).toHaveLength(1)
    const { media, autoplay, currentTime } = loads[0]
    expect(autoplay).toBe(true)
    expect(currentTime).toBe(42)
    expect(media.contentId).toBe(src().url)
    expect(media.contentType).toBe('audio/ogg')
    expect(media.streamType).toBe('BUFFERED')
    expect(media.metadata).toMatchObject({
      title: 'Song',
      artist: 'Artist',
      albumName: 'Album',
      subtitle: 'Artist · Transcoded · FLAC → Opus 160 kbps',
      images: [{ url: 'https://krill.example/api/art/tracks/1/signed?u=1&e=2&s=sig' }],
    })
    expect(events.at(-1)).toEqual({ type: 'status', status: 'playing' })
  })

  it('drives the receiver while casting and reports its time and end', async () => {
    const { local, engine, events, controller, remote, connect, time, playerState } = rig()
    await connect()
    await engine.load(src(), { autoplay: true })
    expect(local.stop).toHaveBeenCalled()
    time(12)
    expect(engine.position).toBe(12)
    expect(events.at(-1)).toEqual({ type: 'time', position: 12 })
    engine.pause()
    expect(controller.playOrPause).toHaveBeenCalledTimes(1)
    engine.seek(50)
    expect(remote.currentTime).toBe(50)
    expect(controller.seek).toHaveBeenCalled()
    engine.setVolume(0.3)
    expect(remote.volumeLevel).toBe(0.3)
    expect(controller.setVolumeLevel).toHaveBeenCalled()
    engine.setMuted(true)
    expect(controller.muteOrUnmute).toHaveBeenCalled()
    playerState('PAUSED')
    expect(events.at(-1)).toEqual({ type: 'status', status: 'paused' })
    playerState('IDLE', 'FINISHED')
    expect(events.slice(-2)).toEqual([{ type: 'status', status: 'stopped' }, { type: 'ended' }])
  })

  it('carries on locally, paused where the receiver was, when the session ends', async () => {
    const { local, engine, connect, disconnect, time } = rig()
    await connect()
    await engine.load(src(), { autoplay: true })
    time(77)
    disconnect()
    expect(local.load).toHaveBeenLastCalledWith(src(), { autoplay: false, startAt: 77 })
    expect(cast.get().state).toBe('not-connected')
  })

  it('says so when the Chromecast cannot reach the server', async () => {
    const { engine, events, loads, connect } = rig()
    await connect()
    await engine.load(src({ url: '/api/stream/1?u=1&e=2&s=sig' }), { autoplay: true }) // jsdom: localhost
    expect(loads).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('localhost') })
  })

  it('plays radio live and lets the track queue go of the receiver', async () => {
    const { engine, events, loads, connect, playerState } = rig()
    await connect()
    await engine.load(src(), { autoplay: true })
    const ok = await engine.loadLive({
      url: 'https://krill.example/api/radio/relay/3?s=sig',
      title: 'Station',
      subtitle: 'Now on air',
      image: 'https://radio.example/logo.png',
      contentType: 'audio/mpeg',
    })
    expect(ok).toBe(true)
    expect(loads[1].media).toMatchObject({
      streamType: 'LIVE',
      metadata: { title: 'Station', subtitle: 'Now on air' },
    })
    const before = events.length
    playerState('PLAYING')
    expect(events).toHaveLength(before) // the radio's state is not the track player's
  })
})

describe('startCasting', () => {
  const secure = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
  beforeEach(() => {
    ;(window as { chrome?: object }).chrome = {}
  })
  afterEach(() => {
    delete (window as { chrome?: object }).chrome
    delete window.__onGCastApiAvailable
    if (secure) Object.defineProperty(window, 'isSecureContext', secure)
    document.head.querySelectorAll('script').forEach((s) => s.remove())
  })

  it('explains that casting needs HTTPS on a plain HTTP page', () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    startCasting(new CastEngine(localEngine()))
    expect(cast.get().state).toBe('unavailable')
    expect(cast.get().reason).toMatch(/HTTPS/)
    expect(document.head.querySelector('script')).toBeNull()
  })

  it('waits for Chromecast to be turned on in Settings before loading the SDK', () => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    castEnabled.set(false)
    startCasting(new CastEngine(localEngine()))
    expect(document.head.querySelector('script')).toBeNull()
    castEnabled.set(true)
    expect(document.head.querySelector('script')?.src).toMatch(/gstatic/)
    castEnabled.set(null)
  })

  it('loads the SDK from gstatic on a secure page and connects when it is ready', () => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    const engine = new CastEngine(localEngine())
    startCasting(engine)
    expect(document.head.querySelector('script')?.src).toMatch(/^https:\/\/www\.gstatic\.com\/cv\/js\/sender/)
    const fake = fakeSdk()
    window.cast = fake.sdk.cast
    window.chrome = fake.sdk.chrome
    window.__onGCastApiAvailable?.(true)
    expect(fake.ctx.setOptions).toHaveBeenCalled()
    toggleCast()
    expect(fake.ctx.requestSession).toHaveBeenCalled()
    delete window.cast
  })
})
