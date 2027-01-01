/**
 * Playback engines (T6.3). The player talks only to `Engine`; the native engine (Android,
 * native-engine.ts) implements the same interface.
 *
 * WebAudioEngine decodes tracks into AudioBuffers and schedules the next one to start on the
 * exact sample the current one ends, which is what makes albums gapless. Tracks longer than
 * LONG_TRACK_SECONDS (or that the browser cannot decode) play through an <audio> element routed
 * into the same graph instead, so a two-hour mix does not need gigabytes of decoded audio; those
 * transitions are not sample-accurate.
 */

import { EQ_BANDS, EQ_Q, filterKind, type EqCurve } from '@/features/player/eq'

export interface EngineSource {
  /** Queue item key: the same track twice in a queue has two keys. */
  key: string
  trackId: number
  url: string
  duration: number | null
  /** Linear gain from ReplayGain. */
  gain: number
  /** Crossfade: seconds its start overlaps the end of the track before it. */
  fade?: number
  /** Media type of the stream, for a Chromecast (decision 141). */
  contentType?: string
  /** The link a Chromecast can open by itself; none for a downloaded track. */
  castUrl?: string
  /** For engines that show the track themselves (the Android notification and Android Auto). */
  meta?: EngineMeta
}

export interface EngineMeta {
  title: string
  artist: string | null
  album: string | null
  /** Track whose cover art to show, if it has any. */
  artTrackId: number | null
  /** The "Transcoded · …" label when the stream is transcoded (PROJECT.md 6.11). */
  badge: string | null
  /** Absolute signed cover link a Chromecast can open (decision 141). */
  artUrl?: string | null
}

export type EngineStatus = 'stopped' | 'loading' | 'playing' | 'paused'

export type EngineEvent =
  | { type: 'time'; position: number }
  | { type: 'status'; status: EngineStatus }
  /** The current track ended and the scheduled next one is now playing (gapless). */
  | { type: 'advanced'; key: string }
  /** The current track ended and nothing was scheduled. */
  | { type: 'ended' }
  | { type: 'error'; message: string }
  /** A remote control (notification, Bluetooth, car) asked for this; native engine only. */
  | { type: 'remote'; action: 'previous' | 'next' }
  /** The links it was given no longer do (a Chromecast came or went), or it holds no next track:
   * give it its next tracks again, with new links. */
  | { type: 'relink' }

export interface Engine {
  load(src: EngineSource, opts: { autoplay: boolean; startAt?: number }): Promise<void>
  /** What plays after the current track; preloaded and scheduled for a gapless start. */
  setNext(src: EngineSource | null, later?: EngineSource[]): void
  /** How many tracks after the current one to give it (`later` holds those past the next); 1 when
   * left out. More on Android, whose player carries on while the web app sleeps. */
  readonly ahead?: number
  play(): Promise<void>
  pause(): void
  stop(): void
  seek(seconds: number): void
  setGain(key: string, gain: number): void
  setVolume(volume: number): void
  setMuted(muted: boolean): void
  /** The equalizer curve with the preamp already limited (eq.ts); null turns it off. */
  setEqualizer(curve: EqCurve | null): void
  readonly position: number
  listen(handler: (e: EngineEvent) => void): () => void
  /** What the engine is already playing when the app starts (the native player outlives the
   * web view); the player takes it up instead of starting it again. */
  attach?(): Promise<{ key: string | null; position: number; status: EngineStatus } | null>
}

export const LONG_TRACK_SECONDS = 12 * 60
const LEAD = 0.05 // seconds between scheduling and the first sample, so starts never clip
const CACHE = 3
/** Equal power, so the music does not dip in the middle of a crossfade. */
const FADE_IN = Float32Array.from({ length: 65 }, (_, i) => Math.sin(((i / 64) * Math.PI) / 2))
const FADE_OUT = FADE_IN.slice().reverse()

// The parts of the Web Audio API the engine uses, so tests can pass a fake.
export interface AudioParamLike {
  value: number
}
export interface RampParamLike extends AudioParamLike {
  setValueCurveAtTime(values: Float32Array, startTime: number, duration: number): unknown
  cancelScheduledValues(startTime: number): unknown
}
export interface AudioNodeLike {
  connect(dest: AudioNodeLike): unknown
  disconnect(): void
}
export interface GainNodeLike extends AudioNodeLike {
  gain: RampParamLike
}
export interface BiquadLike extends AudioNodeLike {
  type: BiquadFilterType
  frequency: AudioParamLike
  Q: AudioParamLike
  gain: AudioParamLike
}
export interface BufferLike {
  duration: number
}
export interface BufferSourceLike extends AudioNodeLike {
  buffer: BufferLike | null
  onended: (() => void) | null
  start(when?: number, offset?: number): void
  stop(when?: number): void
}
export interface ContextLike {
  readonly currentTime: number
  readonly state: string
  readonly destination: AudioNodeLike
  createGain(): GainNodeLike
  createBiquadFilter(): BiquadLike
  createBufferSource(): BufferSourceLike
  createMediaElementSource(el: HTMLMediaElement): AudioNodeLike
  decodeAudioData(data: ArrayBuffer): Promise<BufferLike>
  resume(): Promise<void>
}

export interface WebEngineDeps {
  createContext: () => ContextLike
  fetchBytes: (url: string) => Promise<ArrayBuffer>
  createAudio: (url: string) => HTMLAudioElement
  setInterval: (fn: () => void, ms: number) => number
  clearInterval: (id: number) => void
}

export const browserDeps = (): WebEngineDeps => ({
  createContext: () => new AudioContext() as unknown as ContextLike,
  fetchBytes: async (url) => {
    const r = await fetch(url)
    if (!r.ok)
      throw new Error(
        r.status === 403 ? 'The stream link expired.' : `Couldn’t load the track (${r.status}).`,
      )
    return r.arrayBuffer()
  },
  createAudio: (url) => {
    const el = new Audio()
    el.crossOrigin = 'anonymous'
    el.preload = 'auto'
    el.src = url
    return el
  },
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (id) => window.clearInterval(id),
})

interface Voice {
  src: EngineSource
  gain: GainNodeLike
  /** After `gain`: the crossfade, 1 outside one. */
  fade: GainNodeLike
  buffer: BufferLike | null
  node: BufferSourceLike | null
  el: HTMLAudioElement | null
  elNode: AudioNodeLike | null
  /** Context time at which position 0 of the buffer plays (buffer voices). */
  zero: number
}

export class WebAudioEngine implements Engine {
  private ctx: ContextLike | null = null
  private master: GainNodeLike | null = null
  private filters: BiquadLike[] = []
  private eq: EqCurve | null = null
  private cur: Voice | null = null
  private scheduled: Voice | null = null
  /** The track before, still fading out under the current one. */
  private fading: Voice | null = null
  private nextSrc: EngineSource | null = null
  private status: EngineStatus = 'stopped'
  private pausedAt = 0
  private timer: number | null = null
  private token = 0
  /** Whether the track should sound once it is ready: Pause may come while it loads. */
  private wanted = false
  private volume = 1
  private muted = false
  private cache = new Map<number, Promise<BufferLike>>()
  private handlers = new Set<(e: EngineEvent) => void>()

  private deps: WebEngineDeps

  constructor(deps: WebEngineDeps) {
    this.deps = deps
  }

  listen(handler: (e: EngineEvent) => void) {
    this.handlers.add(handler)
    return () => void this.handlers.delete(handler)
  }

  private emit(e: EngineEvent) {
    this.handlers.forEach((h) => h(e))
  }

  private setStatus(s: EngineStatus) {
    if (s === this.status) return
    this.status = s
    this.emit({ type: 'status', status: s })
    if (s === 'playing' && this.timer === null) {
      this.timer = this.deps.setInterval(() => {
        this.takeOver()
        this.emit({ type: 'time', position: this.position })
      }, 250)
    } else if (s !== 'playing' && this.timer !== null) {
      this.deps.clearInterval(this.timer)
      this.timer = null
    }
  }

  private context(): ContextLike {
    if (!this.ctx) {
      this.ctx = this.deps.createContext()
      this.master = this.ctx.createGain()
      // master (volume and EQ preamp) -> ten EQ filters -> speakers
      let tail: AudioNodeLike = this.master
      for (const [i, f] of EQ_BANDS.entries()) {
        const b = this.ctx.createBiquadFilter()
        b.type = filterKind(i)
        b.frequency.value = f
        b.Q.value = EQ_Q
        tail.connect(b)
        tail = b
        this.filters.push(b)
      }
      tail.connect(this.ctx.destination)
      this.applyVolume()
    }
    return this.ctx
  }

  private applyVolume() {
    // Squared, so the slider feels even to the ear.
    const preamp = this.eq ? 10 ** (this.eq.preamp / 20) : 1
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume ** 2 * preamp
    this.filters.forEach((b, i) => (b.gain.value = this.eq?.gains[i] ?? 0))
  }

  get position(): number {
    const v = this.cur
    if (!v) return 0
    if (this.status !== 'playing') return this.pausedAt
    if (v.el) return v.el.currentTime
    const pos = (this.ctx?.currentTime ?? 0) - v.zero
    return Math.max(0, Math.min(pos, v.buffer?.duration ?? pos))
  }

  private useElement(src: EngineSource) {
    return src.duration === null || src.duration > LONG_TRACK_SECONDS
  }

  private decode(src: EngineSource): Promise<BufferLike> {
    let p = this.cache.get(src.trackId)
    if (!p) {
      const ctx = this.context()
      p = this.deps.fetchBytes(src.url).then((bytes) => ctx.decodeAudioData(bytes))
      p.catch(() => this.cache.delete(src.trackId))
      this.cache.set(src.trackId, p)
      while (this.cache.size > CACHE) this.cache.delete(this.cache.keys().next().value as number)
    }
    return p
  }

  private voice(src: EngineSource, buffer: BufferLike | null): Voice {
    const ctx = this.context()
    const gain = ctx.createGain()
    gain.gain.value = src.gain
    const fade = ctx.createGain()
    gain.connect(fade)
    fade.connect(this.master as GainNodeLike)
    return { src, gain, fade, buffer, node: null, el: null, elNode: null, zero: 0 }
  }

  /** Start a buffer voice at context time `when`, from `offset` seconds into the track. */
  private startBuffer(v: Voice, when: number, offset: number) {
    const ctx = this.context()
    const node = ctx.createBufferSource()
    node.buffer = v.buffer
    node.connect(v.gain)
    node.onended = () => this.onVoiceEnded(v)
    node.start(when, offset)
    v.node = node
    v.zero = when - offset
  }

  private silence(v: Voice | null) {
    if (!v) return
    if (v.node) {
      v.node.onended = null
      try {
        v.node.stop()
      } catch {
        // never started
      }
      v.node.disconnect()
      v.node = null
    }
    if (v.el) {
      v.el.onended = null
      v.el.onerror = null
      v.el.pause()
      v.el.removeAttribute('src')
      v.el.load()
      v.elNode?.disconnect()
      v.el = null
    }
    v.gain.disconnect()
    v.fade.disconnect()
  }

  private unfade(v: Voice) {
    v.fade.gain.cancelScheduledValues(0)
    v.fade.gain.value = 1
  }

  /** In a crossfade the next track is the current one from its first sound on. */
  private takeOver() {
    const next = this.scheduled
    if (!next || !this.cur || (this.ctx?.currentTime ?? 0) < next.zero) return
    this.silence(this.fading)
    this.fading = this.cur
    this.cur = next
    this.scheduled = null
    this.nextSrc = null
    this.emit({ type: 'advanced', key: next.src.key })
  }

  private onVoiceEnded(v: Voice) {
    if (v === this.fading) {
      this.silence(v)
      this.fading = null
      return
    }
    if (v !== this.cur) return
    const next = this.scheduled
    this.silence(v)
    if (next) {
      this.cur = next
      this.scheduled = null
      this.nextSrc = null
      this.emit({ type: 'advanced', key: next.src.key })
    } else {
      this.cur = null
      this.pausedAt = 0
      this.setStatus('stopped')
      this.emit({ type: 'ended' })
    }
  }

  /** Schedule the next buffer to start on the sample the current one ends, or before it for a
   * crossfade. shortcut: tracks over LONG_TRACK_SECONDS play from an <audio> element and do not
   * crossfade; time them by the element if someone wants it. */
  private schedule() {
    const cur = this.cur
    const src = this.nextSrc
    if (!cur || !src || this.scheduled || this.status !== 'playing' || !cur.buffer || !cur.node) return
    if (this.useElement(src)) return
    const token = this.token
    void this.decode(src)
      .then((buffer) => {
        if (token !== this.token || this.nextSrc !== src || this.scheduled || this.cur !== cur) return
        if (this.status !== 'playing' || !cur.buffer) return
        const v = this.voice(src, buffer)
        const end = cur.zero + cur.buffer.duration
        const fade = Math.min(src.fade ?? 0, cur.buffer.duration / 2, buffer.duration / 2)
        const when = Math.max(end - fade, (this.ctx?.currentTime ?? 0) + LEAD)
        this.startBuffer(v, when, 0)
        if (end - when > LEAD) {
          v.fade.gain.setValueCurveAtTime(FADE_IN, when, end - when)
          cur.fade.gain.setValueCurveAtTime(FADE_OUT, when, end - when)
        }
        this.scheduled = v
      })
      .catch(() => {
        // Not decodable here: it will be loaded the normal way when the current track ends.
      })
  }

  private unschedule() {
    if (this.scheduled && this.cur) this.unfade(this.cur)
    this.silence(this.scheduled)
    this.scheduled = null
  }

  /** The track before stops at once: the user paused, moved or went elsewhere. */
  private endFade() {
    if (!this.fading) return
    this.silence(this.fading)
    this.fading = null
    if (this.cur) this.unfade(this.cur)
  }

  async load(src: EngineSource, { autoplay, startAt = 0 }: { autoplay: boolean; startAt?: number }) {
    const token = ++this.token
    this.wanted = autoplay
    this.unschedule()
    this.endFade()
    this.silence(this.cur)
    this.cur = null
    this.pausedAt = startAt
    this.setStatus('loading')
    const ctx = this.context()
    if (autoplay) await ctx.resume().catch(() => undefined)
    let buffer: BufferLike | null = null
    if (!this.useElement(src)) {
      try {
        buffer = await this.decode(src)
      } catch (e) {
        if (token !== this.token) return
        if (e instanceof Error && /expired|\(4\d\d\)/.test(e.message)) {
          this.setStatus('stopped')
          this.emit({ type: 'error', message: e.message })
          return
        }
        buffer = null // decoding failed: try the browser's own decoder
      }
    }
    if (token !== this.token) return
    const v = this.voice(src, buffer)
    if (!buffer) {
      const el = this.deps.createAudio(src.url)
      v.el = el
      v.elNode = ctx.createMediaElementSource(el)
      v.elNode.connect(v.gain)
      el.currentTime = startAt
      el.onended = () => this.onVoiceEnded(v)
      el.onerror = () => {
        if (this.cur !== v) return
        this.setStatus('stopped')
        this.emit({ type: 'error', message: 'This track can’t be played in this browser.' })
      }
    }
    this.cur = v
    if (this.wanted) await this.play()
    else this.setStatus('paused')
  }

  setNext(src: EngineSource | null) {
    const old = this.nextSrc
    if (src?.key === old?.key && src?.url === old?.url && src?.fade === old?.fade) return
    this.unschedule()
    this.nextSrc = src
    if (src && !this.useElement(src)) void this.decode(src).catch(() => undefined) // preload
    this.schedule()
  }

  async play() {
    this.wanted = true
    const v = this.cur
    if (!v || this.status === 'playing') return
    const ctx = this.context()
    await ctx.resume().catch(() => undefined)
    if (v !== this.cur) return
    if (!this.wanted) return this.setStatus('paused')
    if (v.el) {
      try {
        await v.el.play()
      } catch {
        this.setStatus('paused')
        this.emit({ type: 'error', message: 'The browser blocked playback; press play again.' })
        return
      }
      if (v !== this.cur) return
      if (!this.wanted) {
        v.el.pause()
        return this.setStatus('paused')
      }
    } else {
      this.startBuffer(v, ctx.currentTime + LEAD, Math.min(this.pausedAt, v.buffer?.duration ?? 0))
    }
    this.setStatus('playing')
    this.schedule()
  }

  pause() {
    this.wanted = false
    if (this.status === 'playing') this.takeOver()
    const v = this.cur
    if (!v || this.status !== 'playing') return
    this.pausedAt = this.position
    this.unschedule()
    this.endFade()
    if (v.el) v.el.pause()
    else if (v.node) {
      v.node.onended = null
      v.node.stop()
      v.node.disconnect()
      v.node = null
    }
    this.setStatus('paused')
  }

  stop() {
    this.token++
    this.unschedule()
    this.endFade()
    this.silence(this.cur)
    this.cur = null
    this.nextSrc = null
    this.pausedAt = 0
    this.setStatus('stopped')
  }

  seek(seconds: number) {
    const v = this.cur
    if (!v) return
    const t = Math.max(0, Math.min(seconds, v.buffer?.duration ?? v.src.duration ?? seconds))
    if (v.el) {
      v.el.currentTime = t
      this.pausedAt = t
      return
    }
    if (this.status !== 'playing') {
      this.pausedAt = t
      return
    }
    this.unschedule()
    this.endFade()
    if (v.node) {
      v.node.onended = null
      v.node.stop()
      v.node.disconnect()
    }
    this.startBuffer(v, (this.ctx?.currentTime ?? 0) + LEAD, t)
    this.schedule()
    this.emit({ type: 'time', position: t })
  }

  setGain(key: string, gain: number) {
    for (const v of [this.cur, this.scheduled]) if (v?.src.key === key) v.gain.gain.value = gain
    if (this.nextSrc?.key === key) this.nextSrc = { ...this.nextSrc, gain }
  }

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume))
    this.applyVolume()
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.applyVolume()
  }

  setEqualizer(curve: EqCurve | null) {
    this.eq = curve
    this.applyVolume()
  }
}
