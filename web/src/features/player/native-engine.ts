/**
 * The native engine (T10.3): on Android the Media3 player in the Kotlin plugin plays the audio, so
 * playback carries on in the background, on the lock screen and in Android Auto. The `Player` and
 * its queue stay in TypeScript; this class only forwards engine calls to the plugin and the
 * plugin's events back. The plugin sends the same `EngineEvent`s the web engine does.
 */
import type { PluginListenerHandle } from '@capacitor/core'

import type { KrillPlayerPlugin, NativeCast } from '@/lib/platform'

import type { Engine, EngineEvent, EngineSource } from './engine'
import type { EqCurve } from './eq'

/** The part of the plugin the engine uses. */
export type EnginePlugin = Pick<
  KrillPlayerPlugin,
  | 'loadSource'
  | 'setNext'
  | 'play'
  | 'pause'
  | 'stop'
  | 'seek'
  | 'setGain'
  | 'setVolume'
  | 'setEqualizer'
  | 'getState'
  | 'getCast'
> & {
  addListener(event: 'engine', handler: (e: EngineEvent) => void): Promise<PluginListenerHandle>
  addListener(event: 'cast', handler: (e: NativeCast) => void): Promise<PluginListenerHandle>
}

/** Tracks the native player holds past the current one. Android puts the web app to sleep while the
 * screen is off, so with only the next track the music stopped after it. A Chromecast sets the limit:
 * Google allows 64 KB a message, about 1 KB of it per track. */
const AHEAD = 20

export class NativeEngine implements Engine {
  readonly ahead = AHEAD
  /** A Chromecast plays: it needs the server's links, not the phone's downloads. */
  casting = false
  private handlers = new Set<(e: EngineEvent) => void>()
  private pos = 0
  private volume = 1
  private muted = false
  private src: EngineSource | null = null
  /** The item this side believes is playing. */
  private key: string | null = null
  private plugin: EnginePlugin

  constructor(plugin: EnginePlugin) {
    this.plugin = plugin
    void plugin.addListener('engine', (e) => {
      if (e.type === 'time') this.pos = e.position
      else if (e.type === 'advanced') {
        this.pos = 0
        this.key = e.key
      }
      this.emit(e)
    })
    const follow = ({ state }: NativeCast) => {
      if (state === 'connecting') return // also a lost connection being picked up again
      const casting = state === 'connected'
      if (casting === this.casting) return
      this.casting = casting
      this.emit({ type: 'relink' })
    }
    void plugin.addListener('cast', follow)
    void plugin.getCast().then(follow, () => undefined)
  }

  private emit(e: EngineEvent) {
    this.handlers.forEach((h) => h(e))
  }

  get position() {
    return this.pos
  }

  async attach() {
    const s = await this.plugin.getState()
    if (s.key) this.pos = s.position
    this.key = s.key
    return s
  }

  listen(handler: (e: EngineEvent) => void) {
    this.handlers.add(handler)
    return () => void this.handlers.delete(handler)
  }

  async load(src: EngineSource, { autoplay, startAt = 0 }: { autoplay: boolean; startAt?: number }) {
    this.pos = startAt
    this.src = src
    this.key = src.key
    await this.plugin.loadSource({ source: src, autoplay, startAt })
  }

  setNext(src: EngineSource | null, later: EngineSource[] = []) {
    void this.plugin.setNext({ source: src, later, after: this.key })
  }

  async play() {
    // The plugin refuses when its item is no longer the queue's (a radio station on a
    // Chromecast replaced it, decision 141): load it again where it was.
    await this.plugin.play().catch(async () => {
      if (!this.src) return
      await this.load(this.src, { autoplay: true, startAt: this.pos })
      this.emit({ type: 'relink' }) // loading dropped what came after it
    })
  }

  pause() {
    void this.plugin.pause()
  }

  stop() {
    this.pos = 0
    this.src = null
    this.key = null
    void this.plugin.stop()
  }

  seek(seconds: number) {
    this.pos = Math.max(0, seconds)
    void this.plugin.seek({ seconds: this.pos })
  }

  setGain(key: string, gain: number) {
    void this.plugin.setGain({ key, gain })
  }

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume))
    this.sendVolume()
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.sendVolume()
  }

  setEqualizer(curve: EqCurve | null) {
    void this.plugin.setEqualizer({ curve })
  }

  private sendVolume() {
    // Squared like the web engine, so the slider feels the same on both.
    void this.plugin.setVolume({ volume: this.muted ? 0 : this.volume ** 2 })
  }
}
