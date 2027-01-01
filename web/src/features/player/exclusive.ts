/**
 * Exclusive output in the Windows app (decision 242): the app's own player (apps/windows/src-tauri/src/audio)
 * sends a track to the sound device unchanged, past Windows' mixer. `OutputEngine` sits in front of the web
 * engine and uses that player while the setting is on; what it cannot play, the web engine does.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

import type { Engine, EngineEvent, EngineMeta, EngineSource, EngineStatus } from '@/features/player/engine'
import type { EqCurve } from '@/features/player/eq'
import { createMemoryValue, createStoredValue } from '@/lib/store'
import { toast } from '@/lib/toast'

/** A device by Windows' ID for it; '' is Windows' default output, null is off. */
export const exclusiveDevice = createStoredValue<string | null>('krill.exclusive', null)

/** What the device was opened with. */
export interface Output {
  device: string
  rate: number
  bits: number
  /** Every bit of the stream reaches it. */
  exact: boolean
}
export const exclusiveOutput = createMemoryValue<Output | null>(null)

type Event =
  | { type: 'time'; position: number }
  | { type: 'status'; status: EngineStatus }
  | { type: 'advanced'; key: string }
  | { type: 'ended' }
  | { type: 'error'; message: string }
  | { type: 'refused'; key: string; reason: string }
  | ({ type: 'output' } & Output)
  | { type: 'key'; action: 'play' | 'pause' | 'next' | 'previous' }

interface Source {
  key: string
  url: string
  gain: number
}
type Control =
  | { do: 'play' | 'pause' | 'stop' }
  | { do: 'seek' | 'volume'; to: number }
  | { do: 'gain'; key: string; to: number }

export interface ExclusiveBridge {
  listen(handler: (e: Event) => void): void
  load(args: { source: Source; device: string | null; start: number; play: boolean }): void
  next(source: Source | null): void
  control(control: Control): void
  song(song: { title: string; artist: string | null; album: string | null }): void
}

export const outputs = () => invoke<{ id: string; name: string }[]>('audio_devices')

// One after the other: Tauri promises no order between two calls.
let sent = Promise.resolve()
const send = (command: string, args: Record<string, unknown>) => {
  sent = sent
    .then(() => invoke(command, args))
    .then(() => undefined)
    .catch((e: unknown) => console.error(command, e))
}

export const tauriBridge: ExclusiveBridge = {
  listen: (handler) => void listen<Event>('audio', (e) => handler(e.payload)),
  load: (args) => send('audio_load', args),
  next: (source) => send('audio_next', { source }),
  control: (control) => send('audio_control', { control }),
  song: (song) => send('audio_song', { song }),
}

const source = ({ key, url, gain }: EngineSource): Source => ({
  key,
  url: new URL(url, window.location.href).href,
  gain,
})

export class OutputEngine implements Engine {
  private handlers = new Set<(e: EngineEvent) => void>()
  /** The app's player has the current track. */
  private exclusive = false
  private cur: EngineSource | null = null
  private next: EngineSource | null = null
  private status: EngineStatus = 'stopped'
  private pos = 0
  private told = ''
  private volume = 1
  private muted = false

  private shared: Engine
  private bridge: ExclusiveBridge

  constructor(shared: Engine, bridge: ExclusiveBridge = tauriBridge) {
    this.shared = shared
    this.bridge = bridge
    shared.listen((e) => {
      if (this.exclusive) return
      if (e.type === 'advanced') this.advance()
      this.emit(e)
    })
    bridge.listen((e) => this.heard(e))
    bridge.control({ do: 'stop' }) // the page was reloaded
    exclusiveDevice.subscribe(() => this.switch())
  }

  listen(handler: (e: EngineEvent) => void) {
    this.handlers.add(handler)
    return () => void this.handlers.delete(handler)
  }

  private emit(e: EngineEvent) {
    if (e.type === 'status') this.status = e.status
    this.handlers.forEach((h) => h(e))
  }

  private advance() {
    this.cur = this.next
    this.next = null
  }

  private heard(e: Event) {
    if (!this.exclusive) return
    switch (e.type) {
      case 'time':
        this.pos = e.position
        return this.emit(e)
      case 'status':
        if (e.status === 'paused' || e.status === 'stopped') exclusiveOutput.set(null) // given back
        return this.emit(e)
      case 'advanced':
        if (e.key !== this.next?.key) return
        this.advance()
        this.pos = 0
        this.show(this.cur?.meta)
        return this.emit(e)
      case 'refused':
        if (e.key === this.cur?.key) this.fallBack(e.reason)
        return
      case 'output':
        this.told = ''
        return exclusiveOutput.set({ device: e.device, rate: e.rate, bits: e.bits, exact: e.exact })
      case 'key':
        if (e.action === 'play') return void this.play()
        if (e.action === 'pause') return this.pause()
        return this.emit({ type: 'remote', action: e.action })
      default:
        return this.emit(e)
    }
  }

  /** The web engine plays this one; the next one tries the device again. */
  private fallBack(reason: string) {
    this.exclusive = false
    exclusiveOutput.set(null)
    if (reason !== this.told) toast.error(`Playing without exclusive output. ${reason}`)
    this.told = reason
    if (this.cur) void this.shared.load(this.cur, { autoplay: this.status !== 'paused', startAt: this.pos })
  }

  /** The setting changed: the current track goes on the other way. */
  private switch() {
    const { cur, next } = this
    if (!cur) return
    const autoplay = this.status === 'playing' || this.status === 'loading'
    void this.load(cur, { autoplay, startAt: this.position })
    this.setNext(next)
  }

  private show(meta: EngineMeta | undefined) {
    if (meta) this.bridge.song({ title: meta.title, artist: meta.artist, album: meta.album })
  }

  get position() {
    return this.exclusive ? this.pos : this.shared.position
  }

  async load(src: EngineSource, opts: { autoplay: boolean; startAt?: number }) {
    this.cur = src
    this.next = null
    const device = exclusiveDevice.get()
    if (device === null) {
      if (this.exclusive) this.bridge.control({ do: 'stop' })
      this.exclusive = false
      exclusiveOutput.set(null)
      return this.shared.load(src, opts)
    }
    this.exclusive = true
    this.shared.setNext(null)
    this.shared.stop() // lets go of the device
    this.pos = opts.startAt ?? 0
    this.status = opts.autoplay ? 'loading' : 'paused'
    this.applyVolume()
    this.show(src.meta)
    this.bridge.load({ source: source(src), device: device || null, start: this.pos, play: opts.autoplay })
  }

  setNext(src: EngineSource | null) {
    this.next = src
    if (this.exclusive) this.bridge.next(src && source(src))
    else if (exclusiveDevice.get() === null) this.shared.setNext(src)
  }

  async play() {
    if (this.exclusive) this.bridge.control({ do: 'play' })
    else await this.shared.play()
  }

  pause() {
    if (this.exclusive) this.bridge.control({ do: 'pause' })
    else this.shared.pause()
  }

  stop() {
    this.cur = null
    this.next = null
    if (this.exclusive) this.bridge.control({ do: 'stop' })
    else this.shared.stop()
  }

  seek(seconds: number) {
    if (!this.exclusive) return this.shared.seek(seconds)
    this.pos = Math.max(0, seconds)
    this.bridge.control({ do: 'seek', to: this.pos })
  }

  setGain(key: string, gain: number) {
    this.shared.setGain(key, gain)
    if (this.exclusive) this.bridge.control({ do: 'gain', key, to: gain })
  }

  /** The same curve as the web engine's. At full volume the samples are left as they are. */
  private applyVolume() {
    if (this.exclusive) this.bridge.control({ do: 'volume', to: this.muted ? 0 : this.volume ** 2 })
  }

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume))
    this.shared.setVolume(volume)
    this.applyVolume()
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.shared.setMuted(muted)
    this.applyVolume()
  }

  /** Not while the output is exclusive: it changes every sample. */
  setEqualizer(curve: EqCurve | null) {
    this.shared.setEqualizer(curve)
  }
}
