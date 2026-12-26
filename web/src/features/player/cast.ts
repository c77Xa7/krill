/**
 * Chromecast (decision 141). In the browser, `CastEngine` sits behind the `Player` like any
 * engine: it plays through the local (Web Audio) engine until a Cast session starts, then sends
 * the current item to Google's Default Media Receiver and drives it, and hands back to the local
 * engine when the session ends. The receiver fetches the media itself, so it gets absolute signed
 * links (stream and cover). On Android the Media3 `CastPlayer` does this natively (Casting.kt);
 * the web app only shows the device picker and reads the Cast state through the plugin.
 *
 * The Windows app has no such SDK, so cast-desktop.ts offers the engine the same interface over the
 * app's own sender (decision 185).
 *
 * The Cast Web Sender SDK only works in Chromium browsers on a secure context (HTTPS or
 * localhost). It is loaded from www.gstatic.com only there; on plain HTTP the cast button says
 * why it cannot cast instead of doing nothing.
 */
import { useSyncExternalStore } from 'react'
import { toast } from '@/lib/toast'

import { desktopCastSdk } from '@/features/player/cast-desktop'
import type { Engine, EngineEvent, EngineSource, EngineStatus } from '@/features/player/engine'
import type { EqCurve } from '@/features/player/eq'
import { KrillPlayer, isDesktop, isNative, type NativeCast } from '@/lib/platform'
import { createStoredValue } from '@/lib/store'

// --- the parts of the Cast Web Sender SDK Krill uses ------------------------------------------
// (developers.google.com/cast/docs/reference/web_sender); typed here so tests can pass fakes.

interface CastImage {
  url: string
}
interface MediaMetadata {
  title?: string
  subtitle?: string
  artist?: string
  albumName?: string
  images?: CastImage[]
}
interface MediaInfo {
  contentId: string
  streamType: string
  duration: number | null
  metadata: MediaMetadata | null
}
interface LoadRequest {
  autoplay: boolean
  currentTime: number
}
interface CastMedia {
  idleReason: string | null
}
interface CastSession {
  loadMedia(req: LoadRequest): Promise<string | undefined>
  getMediaSession(): CastMedia | null
  getCastDevice(): { friendlyName: string }
}
interface CastContext {
  setOptions(o: { receiverApplicationId: string; autoJoinPolicy: string }): void
  addEventListener(type: string, handler: (e: { castState?: string; sessionState?: string }) => void): void
  getCastState(): string
  getCurrentSession(): CastSession | null
  requestSession(): Promise<unknown>
  endCurrentSession(stopCasting: boolean): void
}
export interface RemotePlayer {
  isConnected: boolean
  isPaused: boolean
  isMuted: boolean
  currentTime: number
  volumeLevel: number
  playerState: string | null
}
interface RemotePlayerController {
  addEventListener(type: string, handler: () => void): void
  playOrPause(): void
  stop(): void
  seek(): void
  setVolumeLevel(): void
  muteOrUnmute(): void
}

export interface CastSdk {
  cast: {
    framework: {
      CastContext: { getInstance(): CastContext }
      CastContextEventType: { CAST_STATE_CHANGED: string }
      RemotePlayer: new () => RemotePlayer
      RemotePlayerController: new (p: RemotePlayer) => RemotePlayerController
      RemotePlayerEventType: {
        IS_CONNECTED_CHANGED: string
        CURRENT_TIME_CHANGED: string
        PLAYER_STATE_CHANGED: string
      }
    }
  }
  chrome: {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: string }
      Image: new (url: string) => CastImage
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: string
        MediaInfo: new (contentId: string, contentType: string) => MediaInfo
        MusicTrackMediaMetadata: new () => MediaMetadata
        GenericMediaMetadata: new () => MediaMetadata
        LoadRequest: new (info: MediaInfo) => LoadRequest
        StreamType: { BUFFERED: string; LIVE: string }
        IdleReason: { FINISHED: string; ERROR: string }
      }
    }
  }
}

// --- Cast state, for the cast button --------------------------------------------------------

export type CastStateName = NativeCast['state']

export interface CastState {
  state: CastStateName
  device: string | null
  /** Why this device cannot cast (plain HTTP), shown instead of a device picker. */
  reason: string | null
}

let castState: CastState = { state: 'unavailable', device: null, reason: null }
const listeners = new Set<() => void>()

function setCast(next: CastState) {
  castState = next
  listeners.forEach((l) => l())
}

export const cast = {
  get: () => castState,
  subscribe(l: () => void) {
    listeners.add(l)
    return () => void listeners.delete(l)
  },
}

export function useCast(): CastState {
  return useSyncExternalStore(cast.subscribe, cast.get, cast.get)
}

/** This device shows the cast button and loads the Cast SDK (Settings, Playback). On by default. */
export const castEnabled = createStoredValue<boolean>('krill.cast', true)

const STATES: Record<string, CastStateName> = {
  NO_DEVICES_AVAILABLE: 'no-devices',
  NOT_CONNECTED: 'not-connected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
}

/** The receiver fetches by itself: links must be absolute and reach the server from the TV. */
function forReceiver(url: string): string {
  return new URL(url, window.location.href).href
}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/

// --- the engine -------------------------------------------------------------------------------

export interface LiveMedia {
  url: string
  title: string
  subtitle: string | null
  image: string | null
  contentType: string
}

export class CastEngine implements Engine {
  private handlers = new Set<(e: EngineEvent) => void>()
  private sdk: CastSdk | null = null
  private ctx: CastContext | null = null
  private remote: RemotePlayer | null = null
  private controller: RemotePlayerController | null = null
  private cur: EngineSource | null = null
  private next: EngineSource | null = null
  private localStatus: EngineStatus = 'stopped'
  /** The receiver plays our item (not nothing, and not the radio). */
  private remoteLoaded = false
  private loading = false
  private pos = 0
  private local: Engine

  constructor(local: Engine) {
    this.local = local
    local.listen((e) => {
      if (e.type === 'status') this.localStatus = e.status
      if (e.type === 'advanced') this.cur = e.key === this.next?.key ? this.next : this.cur
      if (!this.casting) this.emit(e)
    })
  }

  /** The SDK is ready: follow the Cast state and the session. */
  connect(sdk: CastSdk) {
    const fw = sdk.cast.framework
    const ctx = fw.CastContext.getInstance()
    ctx.setOptions({
      receiverApplicationId: sdk.chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: sdk.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    })
    this.sdk = sdk
    this.ctx = ctx
    const remote = new fw.RemotePlayer()
    const controller = new fw.RemotePlayerController(remote)
    this.remote = remote
    this.controller = controller
    const report = () =>
      setCast({
        state: STATES[ctx.getCastState()] ?? 'unavailable',
        device: ctx.getCurrentSession()?.getCastDevice().friendlyName ?? null,
        reason: null,
      })
    ctx.addEventListener(fw.CastContextEventType.CAST_STATE_CHANGED, report)
    report()
    controller.addEventListener(fw.RemotePlayerEventType.IS_CONNECTED_CHANGED, () =>
      remote.isConnected ? void this.started() : this.ended(),
    )
    controller.addEventListener(fw.RemotePlayerEventType.CURRENT_TIME_CHANGED, () => {
      if (!this.remoteLoaded) return
      this.pos = remote.currentTime
      this.emit({ type: 'time', position: remote.currentTime })
    })
    controller.addEventListener(fw.RemotePlayerEventType.PLAYER_STATE_CHANGED, () => this.remoteState())
  }

  get casting(): boolean {
    return this.remote?.isConnected === true
  }

  private emit(e: EngineEvent) {
    this.handlers.forEach((h) => h(e))
  }

  listen(handler: (e: EngineEvent) => void) {
    this.handlers.add(handler)
    return () => void this.handlers.delete(handler)
  }

  /** A session started: what was playing here carries on on the receiver. */
  private async started() {
    const playing = this.localStatus === 'playing' || this.localStatus === 'loading'
    this.pos = this.local.position
    this.local.pause()
    this.remoteLoaded = false
    if (this.cur && playing) await this.loadRemote(this.cur, true, this.pos)
    else if (this.cur) this.emit({ type: 'status', status: 'paused' })
  }

  /** The session ended: carry on here from where the receiver was. */
  private ended() {
    this.remoteLoaded = false
    if (!this.cur) return
    void this.local.load(this.cur, { autoplay: false, startAt: this.pos })
    this.local.setNext(this.next)
  }

  private remoteState() {
    const r = this.remote
    if (!r || !this.remoteLoaded || this.loading) return
    switch (r.playerState) {
      case 'PLAYING':
        return this.emit({ type: 'status', status: 'playing' })
      case 'PAUSED':
        return this.emit({ type: 'status', status: 'paused' })
      case 'BUFFERING':
        return this.emit({ type: 'status', status: 'loading' })
    }
    // IDLE: finished, failed, or replaced by another sender.
    const reason = this.ctx?.getCurrentSession()?.getMediaSession()?.idleReason
    const reasons = this.sdk?.chrome.cast.media.IdleReason
    this.remoteLoaded = false
    this.emit({ type: 'status', status: 'stopped' })
    if (reason === reasons?.FINISHED) {
      this.pos = 0
      this.emit({ type: 'ended' })
    } else if (reason === reasons?.ERROR) {
      this.emit({ type: 'error', message: 'The Chromecast couldn’t play this track.' })
    }
  }

  private async loadRemote(src: EngineSource, autoplay: boolean, startAt: number) {
    const session = this.ctx?.getCurrentSession()
    const media = this.sdk?.chrome.cast.media
    if (!session || !media || !this.sdk) return
    const url = forReceiver(src.castUrl ?? src.url)
    if (LOOPBACK.test(new URL(url).hostname)) {
      this.emit({ type: 'status', status: 'stopped' })
      this.emit({
        type: 'error',
        message: 'A Chromecast can’t reach Krill at localhost. Open Krill by its network address to cast.',
      })
      return
    }
    const info = new media.MediaInfo(url, src.contentType ?? 'audio/mpeg')
    info.streamType = media.StreamType.BUFFERED
    info.duration = src.duration
    const md = new media.MusicTrackMediaMetadata()
    const m = src.meta
    md.title = m?.title
    md.artist = m?.artist ?? undefined
    md.albumName = m?.album ?? undefined
    // The "Transcoded · …" label goes with the media too (PROJECT.md 6.11), as on Android.
    md.subtitle = [m?.artist, m?.badge].filter(Boolean).join(' · ') || undefined
    md.images = m?.artUrl ? [new this.sdk.chrome.cast.Image(forReceiver(m.artUrl))] : []
    info.metadata = md
    const req = new media.LoadRequest(info)
    req.autoplay = autoplay
    req.currentTime = startAt
    this.pos = startAt
    this.loading = true
    this.emit({ type: 'status', status: 'loading' })
    let failed: unknown
    try {
      failed = await session.loadMedia(req)
    } catch (e) {
      failed = e ?? 'failed'
    }
    this.loading = false
    if (src !== this.cur) return
    if (failed) {
      this.emit({ type: 'status', status: 'stopped' })
      this.emit({ type: 'error', message: 'The Chromecast couldn’t load this track.' })
      return
    }
    this.remoteLoaded = true
    this.emit({ type: 'status', status: autoplay ? 'playing' : 'paused' })
  }

  /** A live radio stream on the receiver; the track queue lets go of it. */
  async loadLive(live: LiveMedia): Promise<boolean> {
    const session = this.ctx?.getCurrentSession()
    const media = this.sdk?.chrome.cast.media
    if (!session || !media || !this.sdk) return false
    this.remoteLoaded = false
    const info = new media.MediaInfo(forReceiver(live.url), live.contentType)
    info.streamType = media.StreamType.LIVE
    info.duration = null
    const md = new media.GenericMediaMetadata()
    md.title = live.title
    md.subtitle = live.subtitle ?? undefined
    md.images = live.image ? [new this.sdk.chrome.cast.Image(live.image)] : []
    info.metadata = md
    const req = new media.LoadRequest(info)
    req.autoplay = true
    const failed: unknown = await session.loadMedia(req).catch((e: unknown) => e ?? 'failed')
    if (failed) throw new Error('The Chromecast couldn’t play this station.')
    return true
  }

  stopLive() {
    if (this.casting && !this.remoteLoaded) this.controller?.stop()
  }

  requestSession() {
    if (this.casting) this.ctx?.endCurrentSession(true)
    else void this.ctx?.requestSession().catch(() => undefined) // the user closed the picker
  }

  // --- Engine ---------------------------------------------------------------------------------

  get position() {
    if (!this.casting) return this.local.position
    return this.remoteLoaded && this.remote ? this.remote.currentTime : this.pos
  }

  async load(src: EngineSource, opts: { autoplay: boolean; startAt?: number }) {
    this.cur = src
    if (!this.casting) return this.local.load(src, opts)
    this.local.stop()
    if (opts.autoplay) await this.loadRemote(src, true, opts.startAt ?? 0)
    else {
      this.remoteLoaded = false
      this.pos = opts.startAt ?? 0
      this.emit({ type: 'status', status: 'paused' })
    }
  }

  setNext(src: EngineSource | null) {
    this.next = src
    if (!this.casting) this.local.setNext(src)
  }

  async play() {
    if (!this.casting) return this.local.play()
    if (!this.remoteLoaded) {
      if (this.cur) await this.loadRemote(this.cur, true, this.pos)
    } else if (this.remote?.isPaused) this.controller?.playOrPause()
  }

  pause() {
    if (!this.casting) return this.local.pause()
    if (this.remoteLoaded && this.remote && !this.remote.isPaused) this.controller?.playOrPause()
  }

  stop() {
    this.cur = null
    this.next = null
    this.local.stop()
    if (this.casting && this.remoteLoaded) {
      this.remoteLoaded = false
      this.controller?.stop()
    }
  }

  seek(seconds: number) {
    if (!this.casting) return this.local.seek(seconds)
    this.pos = Math.max(0, seconds)
    if (this.remoteLoaded && this.remote) {
      this.remote.currentTime = this.pos
      this.controller?.seek()
    }
  }

  setGain(key: string, gain: number) {
    this.local.setGain(key, gain) // ReplayGain applies here only; the receiver plays as is
  }

  setVolume(volume: number) {
    this.local.setVolume(volume)
    if (this.casting && this.remote) {
      this.remote.volumeLevel = Math.max(0, Math.min(1, volume))
      this.controller?.setVolumeLevel()
    }
  }

  setMuted(muted: boolean) {
    this.local.setMuted(muted)
    if (this.casting && this.remote && this.remote.isMuted !== muted) this.controller?.muteOrUnmute()
  }

  setEqualizer(curve: EqCurve | null) {
    this.local.setEqualizer(curve)
  }
}

// --- wiring -----------------------------------------------------------------------------------

let webEngine: CastEngine | null = null

const SDK_URL = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'

declare global {
  interface Window {
    __onGCastApiAvailable?: (available: boolean) => void
    cast?: CastSdk['cast']
    chrome?: CastSdk['chrome'] | object
  }
}

/** Starts casting support for the app's player once it is turned on: the SDK in Chromium on
 * HTTPS, the plugin on Android, the app's own sender on Windows. Elsewhere (Firefox, Safari) the button
 * says why. */
export function startCasting(engine: CastEngine | null) {
  if (castEnabled.get()) return begin(engine)
  const off = castEnabled.subscribe(() => {
    if (!castEnabled.get()) return
    off()
    begin(engine)
  })
}

function begin(engine: CastEngine | null) {
  if (isNative()) {
    const show = (s: NativeCast) => setCast({ state: s.state, device: s.device, reason: null })
    void KrillPlayer.getCast().then(show, () => undefined)
    void KrillPlayer.addListener('cast', show)
    return
  }
  if (engine && isDesktop()) {
    webEngine = engine
    void desktopCastSdk()
      .then((sdk) => engine.connect(sdk))
      .catch((e: unknown) =>
        setCast({ state: 'unavailable', device: null, reason: `Casting didn’t start: ${String(e)}` }),
      )
    return
  }
  if (!engine || !('chrome' in window)) {
    setCast({
      state: 'unavailable',
      device: null,
      reason: 'Casting works in Chrome or Edge, and in the Krill apps for Windows, Linux and Android.',
    })
    return
  }
  if (!window.isSecureContext) {
    setCast({
      state: 'unavailable',
      device: null,
      reason: 'Casting needs Krill on HTTPS: Chrome only casts from secure pages.',
    })
    return
  }
  webEngine = engine
  window.__onGCastApiAvailable = (available) => {
    if (available && window.cast && window.chrome && 'cast' in window.chrome)
      engine.connect({ cast: window.cast, chrome: window.chrome as CastSdk['chrome'] })
  }
  const s = document.createElement('script')
  s.src = SDK_URL
  s.async = true
  document.head.appendChild(s)
}

/** The cast button: the device picker, or stop casting (the device's controls on Android). */
export function toggleCast() {
  if (isNative()) void KrillPlayer.showCastDialog().catch((e: Error) => toast.error(e.message))
  else webEngine?.requestSession()
}

/** Plays a live stream on the connected Chromecast; false when not casting. */
export async function castLive(live: LiveMedia): Promise<boolean> {
  if (isNative()) {
    if (castState.state !== 'connected') return false
    await KrillPlayer.castStream(live)
    return true
  }
  return (await webEngine?.loadLive(live)) ?? false
}

export function stopLive() {
  if (isNative()) void KrillPlayer.stop()
  else webEngine?.stopLive()
}
