/**
 * The `Player` (T6.2): the only thing the UI talks to. It owns the queue, asks the server for
 * stream links, drives an `Engine`, counts plays and skips, and keeps the queue per device.
 */
import { ApiError } from '@/features/auth/api'
import type { Engine, EngineEvent, EngineSource, EngineStatus } from '@/features/player/engine'
import { cleanSettings, engineCurve, type EqSettings } from '@/features/player/eq'
import * as Q from '@/features/player/queue'
import {
  ListenTracker,
  defaultReplayGain,
  replayGainFactor,
  type ReplayGainSettings,
  type ReplayGainTags,
} from '@/features/player/rules'

export interface SourceInfo {
  transcoded: boolean
  label: string
}

export interface StreamInfo {
  url: string
  expires_at: string
  duration: number | null
  source: SourceInfo
  replaygain: ReplayGainTags
  /** For a Chromecast (decision 141); downloaded tracks have none. */
  content_type?: string
  cast_url?: string
  art_url?: string
}

/** What Auto-DJ goes on (decision 234): like these, or within a genre or decade; anything when it
 * has only a label. */
export interface DjFrom {
  label: string
  track_ids?: number[]
  album_id?: number
  artist_id?: number
  genre?: string
  decade?: number
}

export interface PlayerApi {
  /** Auto-DJ's next tracks. */
  similar?(from: Omit<DjFrom, 'label'>, exclude: number[]): Promise<Q.PlayableTrack[]>
  streamInfo(trackId: number): Promise<StreamInfo>
  reportPlay(trackId: number, kind: 'play' | 'skip', seconds: number): Promise<void>
}

export interface PlayerStorage {
  load(): SavedPlayer | null
  save(s: SavedPlayer): void
}

export interface SavedPlayer {
  queue: Q.QueueState
  position: number
  volume: number
  muted: boolean
  replayGain: ReplayGainSettings
  equalizer?: EqSettings
  stopAfter?: boolean
  autoDj?: boolean
  dj?: DjFrom | null
  crossfade?: number
}

export interface PlayerState {
  queue: Q.QueueState
  status: EngineStatus
  position: number
  duration: number | null
  source: SourceInfo | null
  volume: number
  muted: boolean
  replayGain: ReplayGainSettings
  equalizer: EqSettings
  /** The sleep timer set to the end of this track (sleep.ts). */
  stopAfter: boolean
  /** This device's setting: when the queue runs out, Auto-DJ goes on with similar tracks. */
  autoDj: boolean
  /** What Auto-DJ was started from; it then goes on without end, whatever the setting. */
  dj: DjFrom | null
  /** Seconds one track runs into the next; 0 is off. Never within an album. */
  crossfade: number
  error: string | null
}

export interface Player {
  getState(): PlayerState
  subscribe(listener: () => void): () => void
  playTracks(tracks: Q.PlayableTrack[], start?: number): Promise<void>
  add(tracks: Q.PlayableTrack[]): void
  playNext(tracks: Q.PlayableTrack[]): void
  remove(keys: string[]): void
  move(key: string, to: number): void
  clear(): void
  jumpTo(key: string): Promise<void>
  play(): Promise<void>
  pause(): void
  toggle(): Promise<void>
  seek(seconds: number): void
  next(): Promise<void>
  previous(): Promise<void>
  setShuffle(on: boolean): void
  setRepeat(r: Q.Repeat): void
  /** Stop when this track ends, with the next one ready. */
  setStopAfter(on: boolean): void
  /** Plays tracks like these without end, after `first` when given. */
  playSimilar(from: DjFrom, first?: Q.PlayableTrack): Promise<void>
  setAutoDj(on: boolean): void
  setCrossfade(seconds: number): void
  setVolume(v: number): void
  setMuted(m: boolean): void
  setReplayGain(s: ReplayGainSettings): void
  /** This device's equalizer (M14). */
  setEqualizer(s: EqSettings): void
  /** Transcode settings changed: later tracks get new stream links. The playing one carries on. */
  reloadStreams(): void
}

const REFRESH_MS = 10 * 60 * 1000 // fetch a new link when the old one has less than this left

const EARLY_MS = 2000
const LINK_TRIES = 3

const DJ_LEFT = 5 // Auto-DJ adds more when fewer than this are left to play
const DJ_KEPT = 100 // played tracks kept in an endless queue
const DJ_EXCLUDED = 500

/** A link whose request got no answer is asked for again: without it the music stops before that
 * track. The server's own no is final. */
async function askAgain<T>(ask: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await ask()
    } catch (e) {
      if (n === LINK_TRIES || !(e instanceof ApiError) || e.status !== 0) throw e
      await new Promise((r) => setTimeout(r, 500 * n))
    }
  }
}

const djQuery = ({ track_ids, album_id, artist_id, genre, decade }: Partial<DjFrom>) => ({
  track_ids,
  album_id,
  artist_id,
  genre,
  decade,
})

export class QueuePlayer implements Player {
  private state: PlayerState
  private listeners = new Set<() => void>()
  private infos = new Map<number, Promise<StreamInfo>>()
  private tracker: ListenTracker | null = null
  private loadedKey: string | null = null
  private lastSaved = 0
  private prepared = 0
  private starts = 0
  private savedStop: boolean
  private toppingUp = false

  private engine: Engine
  private api: PlayerApi
  private storage: PlayerStorage
  private random: () => number

  constructor(engine: Engine, api: PlayerApi, storage: PlayerStorage, random: () => number = Math.random) {
    this.engine = engine
    this.api = api
    this.storage = storage
    this.random = random
    const saved = storage.load()
    this.savedStop = !!saved?.stopAfter
    this.state = {
      queue: saved?.queue ?? Q.emptyQueue,
      status: 'stopped',
      position: saved?.position ?? 0,
      duration: null,
      source: null,
      volume: saved?.volume ?? 1,
      muted: saved?.muted ?? false,
      replayGain: saved?.replayGain ?? defaultReplayGain,
      equalizer: cleanSettings(saved?.equalizer),
      autoDj: saved?.autoDj ?? false,
      dj: saved?.dj ?? null,
      crossfade: saved?.crossfade ?? 0,
      stopAfter: false, // one set yesterday is over, unless the music still plays (attached)
      error: null,
    }
    this.state.duration = Q.current(this.state.queue)?.track.duration ?? null
    engine.setVolume(this.state.volume)
    engine.setMuted(this.state.muted)
    engine.setEqualizer(engineCurve(this.state.equalizer))
    engine.listen((e) => this.onEngine(e))
    void engine.attach?.().then(
      (s) => s && this.attached(s.key, s.position, s.status),
      () => undefined,
    )
  }

  /** The engine was already playing an item of the saved queue (queue sync, T11.1). */
  private attached(key: string | null, position: number, status: EngineStatus) {
    if (!key || this.loadedKey) return
    const queue = Q.jump(this.state.queue, key)
    if (Q.current(queue)?.key !== key) return
    this.loadedKey = key
    this.startTracking(queue)
    this.set({
      queue,
      position,
      status,
      duration: Q.current(queue)?.track.duration ?? null,
      stopAfter: this.savedStop,
    })
    void this.refreshSource(queue)
    this.prepareNext()
  }

  getState = () => this.state
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }

  private set(patch: Partial<PlayerState>, save = true) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((l) => l())
    if (save) this.persist()
  }

  private persist() {
    const s = this.state
    this.lastSaved = Date.now()
    this.storage.save({
      queue: s.queue,
      position: s.position,
      volume: s.volume,
      muted: s.muted,
      replayGain: s.replayGain,
      equalizer: s.equalizer,
      stopAfter: s.stopAfter,
      autoDj: s.autoDj,
      dj: s.dj,
      crossfade: s.crossfade,
    })
  }

  // --- stream links --------------------------------------------------------------------

  private info(trackId: number): Promise<StreamInfo> {
    const cached = this.infos.get(trackId)
    if (cached) return cached
    const p = askAgain(() => this.api.streamInfo(trackId))
    this.infos.set(trackId, p)
    p.then(
      (i) => {
        const ttl = Date.parse(i.expires_at) - Date.now() - REFRESH_MS
        setTimeout(() => this.infos.get(trackId) === p && this.infos.delete(trackId), Math.max(0, ttl))
      },
      () => this.infos.delete(trackId),
    )
    return p
  }

  private async source(
    item: Q.QueueItem,
    before: Q.QueueItem | null = null,
  ): Promise<{ src: EngineSource; info: StreamInfo }> {
    const info = await this.info(item.track.id)
    const sameAlbum = item.track.album_id !== null && item.track.album_id === before?.track.album_id
    const fade = before && !sameAlbum ? this.state.crossfade : 0
    return {
      info,
      src: {
        key: item.key,
        trackId: item.track.id,
        url: info.url,
        duration: info.duration ?? item.track.duration,
        gain: replayGainFactor(info.replaygain, this.state.replayGain),
        ...(fade && { fade }),
        contentType: info.content_type,
        castUrl: info.cast_url,
        meta: {
          title: item.track.title ?? item.track.file_name,
          artist: item.track.artist,
          album: item.track.album,
          artTrackId: item.track.has_art ? item.track.id : null,
          badge: info.source.transcoded ? info.source.label : null,
          artUrl: item.track.has_art ? info.art_url : null,
        },
      },
    }
  }

  // --- engine --------------------------------------------------------------------------

  private onEngine(e: EngineEvent) {
    switch (e.type) {
      case 'time': {
        if (this.loadedKey === null) break
        if (this.tracker?.tick(e.position)) this.report('play', this.tracker)
        this.set({ position: e.position }, Date.now() - this.lastSaved > 5000)
        break
      }
      case 'status':
        if (e.status !== 'playing') this.tracker?.reset()
        this.set({ status: e.status }, false)
        break
      case 'advanced': {
        // Already on it, and it does not repeat: said twice. Following it again would put the time
        // back to 0:00 and hand the engine its next track again, over and over.
        const next = Q.peekNext(this.state.queue)
        if (e.key === this.loadedKey && (next === null || this.state.queue.items[next].key !== e.key)) break
        const q = Q.advance(this.state.queue)
        const queue = q && Q.current(q)?.key === e.key ? q : Q.jump(this.state.queue, e.key)
        this.loadedKey = e.key
        this.startTracking(queue)
        this.set({ queue, position: 0, duration: Q.current(queue)?.track.duration ?? null })
        void this.refreshSource(queue)
        this.prepareNext()
        break
      }
      case 'ended': {
        const q = Q.advance(this.state.queue)
        this.loadedKey = null
        const sleep = this.state.stopAfter
        if (sleep) this.set({ stopAfter: false })
        if (q) void this.start(q, !sleep)
        else this.set({ position: 0, status: 'stopped' })
        break
      }
      case 'error':
        this.set({ error: e.message }, false)
        break
      case 'remote':
        void (e.action === 'previous' ? this.previous() : this.next())
        break
      case 'relink':
        this.infos.clear()
        if (this.loadedKey) this.prepareNext()
        break
    }
  }

  private startTracking(q: Q.QueueState) {
    const cur = Q.current(q)
    this.tracker = cur ? new ListenTracker(cur.track.id, cur.track.duration) : null
  }

  private report(kind: 'play' | 'skip', t: ListenTracker) {
    void this.api.reportPlay(t.trackId, kind, Math.round(t.listened * 10) / 10).catch(() => undefined)
  }

  /** The user left the current track early: count a skip. */
  private leaving() {
    if (this.tracker?.isSkip()) this.report('skip', this.tracker)
    this.tracker = null
  }

  private async refreshSource(q: Q.QueueState) {
    const cur = Q.current(q)
    if (!cur) return
    try {
      const { info } = await this.source(cur)
      if (Q.current(this.state.queue)?.key === cur.key) this.set({ source: info.source }, false)
    } catch {
      // the label is optional
    }
  }

  /** Auto-DJ: more tracks before the queue runs out. Early on a phone, which puts this page to
   * sleep with the screen off. */
  private async topUp() {
    const { queue: q, autoDj, dj, stopAfter } = this.state
    if (!this.api.similar || this.toppingUp || (!autoDj && !dj) || stopAfter) return
    if (q.index < 0 || q.repeat !== 'off') return
    if (q.items.length - 1 - q.index >= Math.max(DJ_LEFT, this.engine.ahead ?? 1)) return
    const ids = q.items.map((i) => i.track.id)
    const last = q.items[q.items.length - 1].key
    // Started from tracks, or from nothing: also go on from the end of the queue.
    const from = dj && !dj.track_ids ? dj : { track_ids: [...(dj?.track_ids ?? []), ...ids.slice(-5)] }
    this.toppingUp = true
    let found: Q.PlayableTrack[] = []
    try {
      found = await this.api.similar(djQuery(from), ids.slice(-DJ_EXCLUDED))
    } catch {
      // out of reach: the next track asks again
    } finally {
      this.toppingUp = false
    }
    const now = this.state
    if (!found.length || (!now.autoDj && !now.dj)) return
    if (now.queue.items[now.queue.items.length - 1]?.key !== last) return void this.topUp() // changed meanwhile
    const old = now.queue.items.slice(0, Math.max(0, now.queue.index - DJ_KEPT)).map((i) => i.key)
    this.set({ queue: Q.add(Q.remove(now.queue, old), found, true) })
    this.prepareNext()
  }

  private prepareNext() {
    void this.topUp()
    // With nothing after it the engine stops by itself, also on a phone that put this page to sleep.
    const items = this.state.stopAfter ? [] : Q.upcoming(this.state.queue, this.engine.ahead ?? 1)
    const turn = ++this.prepared
    if (!items.length) {
      this.engine.setNext(null)
      return
    }
    const srcs = items.map((): EngineSource | null => null)
    const give = (all: boolean) => {
      if (turn !== this.prepared || Q.upcoming(this.state.queue, 1)[0]?.key !== items[0].key) return
      const failed = srcs.indexOf(null) // no gaps: the tracks before the first one without a link
      const [next, ...later] = (failed < 0 ? srcs : srcs.slice(0, failed)) as EngineSource[]
      if (next || all) this.engine.setNext(next ?? null, later)
    }
    // Some links are late: what is here already goes ahead, as a locked phone puts this page to sleep.
    const early = setTimeout(() => give(false), EARLY_MS)
    void Promise.all(
      items.map((item, n) =>
        this.source(item, items[n - 1] ?? Q.current(this.state.queue)).then(
          ({ src }) => void (srcs[n] = src),
          () => undefined,
        ),
      ),
    ).then(() => {
      clearTimeout(early)
      give(true)
    })
  }

  private async start(queue: Q.QueueState, autoplay: boolean, startAt = 0) {
    const cur = Q.current(queue)
    const turn = ++this.starts
    const still = () => turn === this.starts && Q.current(this.state.queue)?.key === cur?.key
    this.loadedKey = null // what still plays while the new link is fetched is not this track
    this.startTracking(queue)
    this.set({ queue, position: startAt, duration: cur?.track.duration ?? null, error: null })
    if (!cur) {
      this.engine.stop()
      return
    }
    this.set({ status: 'loading' }, false)
    try {
      const { src, info } = await this.source(cur)
      if (!still()) return
      this.loadedKey = cur.key
      this.set({ source: info.source, duration: src.duration }, false)
      await this.engine.load(src, { autoplay, startAt })
      this.prepareNext()
    } catch (e) {
      if (!still()) return
      this.loadedKey = null
      this.tracker = null
      this.engine.stop()
      this.set(
        { status: 'stopped', error: e instanceof Error ? e.message : 'Couldn’t play this track.' },
        false,
      )
    }
  }

  // --- Player --------------------------------------------------------------------------

  async playTracks(tracks: Q.PlayableTrack[], start = 0) {
    this.leaving()
    this.set({ dj: null }, false)
    await this.start(Q.setQueue(this.state.queue, tracks, start, this.random), true)
  }

  async playSimilar(from: DjFrom, first?: Q.PlayableTrack) {
    if (!this.api.similar) return
    const found = await this.api.similar(djQuery(from), first ? [first.id] : [])
    if (!first && !found.length) throw new Error('There is nothing to play here.')
    const cur = Q.current(this.state.queue)
    const q = Q.setRepeat(this.state.queue, 'off')
    if (first && cur?.track.id === first.id && this.loadedKey === cur.key) {
      // It plays already: only what comes after it changes.
      const after = q.items.slice(q.index + 1).map((i) => i.key)
      this.set({ dj: from, queue: Q.add(Q.remove(q, after), found, true) })
      this.prepareNext()
      return
    }
    this.leaving()
    this.set({ dj: from }, false)
    await this.start(Q.add(Q.add(Q.clear(q), first ? [first] : []), found, true), true)
  }

  setAutoDj(on: boolean) {
    if (on) this.set({ autoDj: true })
    else this.set({ autoDj: false, dj: null, queue: Q.withoutAuto(this.state.queue) })
    this.prepareNext()
  }

  add(tracks: Q.PlayableTrack[]) {
    const wasEmpty = this.state.queue.index < 0
    this.set({ queue: Q.add(Q.withoutAuto(this.state.queue), tracks) })
    if (wasEmpty) this.set({ position: 0, duration: Q.current(this.state.queue)?.track.duration ?? null })
    this.prepareNext()
  }

  playNext(tracks: Q.PlayableTrack[]) {
    this.set({ queue: Q.playNext(this.state.queue, tracks) })
    this.prepareNext()
  }

  remove(keys: string[]) {
    const before = Q.current(this.state.queue)?.key
    const queue = Q.remove(this.state.queue, keys)
    if (before && keys.includes(before)) {
      this.leaving()
      void this.start(queue, this.state.status === 'playing')
    } else {
      this.set({ queue })
      this.prepareNext()
    }
  }

  move(key: string, to: number) {
    this.set({ queue: Q.move(this.state.queue, key, to) })
    this.prepareNext()
  }

  clear() {
    this.leaving()
    this.loadedKey = null
    this.engine.stop()
    this.set({
      queue: Q.clear(this.state.queue),
      position: 0,
      duration: null,
      source: null,
      stopAfter: false,
      dj: null,
    })
  }

  async jumpTo(key: string) {
    this.leaving()
    await this.start(Q.jump(this.state.queue, key), true)
  }

  async play() {
    const cur = Q.current(this.state.queue)
    if (!cur) return
    if (this.loadedKey === cur.key) await this.engine.play()
    else await this.start(this.state.queue, true, this.state.position)
  }

  pause() {
    this.engine.pause()
    if (this.loadedKey === null) {
      this.starts++ // a track still on its way must not start later, over a station say
      if (this.state.status === 'loading') this.set({ status: 'paused' }, false)
    }
    this.persist()
  }

  async toggle() {
    if (this.state.status === 'playing') this.pause()
    else await this.play()
  }

  seek(seconds: number) {
    this.tracker?.reset()
    if (this.loadedKey) this.engine.seek(seconds)
    this.set({ position: seconds })
  }

  async next() {
    const q = Q.next(this.state.queue)
    if (!q) return
    this.leaving()
    await this.start(q, this.state.status === 'playing' || this.state.status === 'loading')
  }

  async previous() {
    if (this.state.position > 3) {
      this.seek(0)
      return
    }
    const q = Q.previous(this.state.queue)
    if (q === this.state.queue) {
      this.seek(0)
      return
    }
    this.leaving()
    await this.start(q, this.state.status === 'playing' || this.state.status === 'loading')
  }

  setShuffle(on: boolean) {
    this.set({ queue: Q.setShuffle(this.state.queue, on, this.random) })
    this.prepareNext()
  }

  setRepeat(r: Q.Repeat) {
    this.set({ queue: Q.setRepeat(this.state.queue, r) })
    this.prepareNext()
  }

  setStopAfter(on: boolean) {
    this.set({ stopAfter: on })
    this.prepareNext()
  }

  setCrossfade(seconds: number) {
    this.set({ crossfade: seconds })
    this.prepareNext()
  }

  setVolume(v: number) {
    this.engine.setVolume(v)
    this.set({ volume: v, muted: v === 0 ? this.state.muted : false })
    this.engine.setMuted(this.state.muted)
  }

  setMuted(m: boolean) {
    this.engine.setMuted(m)
    this.set({ muted: m })
  }

  setReplayGain(s: ReplayGainSettings) {
    this.set({ replayGain: s })
    for (const item of [Q.current(this.state.queue)]) {
      if (!item) continue
      void this.info(item.track.id).then((i) =>
        this.engine.setGain(item.key, replayGainFactor(i.replaygain, s)),
      )
    }
    this.engine.setNext(null)
    this.prepareNext()
  }

  setEqualizer(s: EqSettings) {
    const eq = cleanSettings(s)
    this.engine.setEqualizer(engineCurve(eq))
    this.set({ equalizer: eq })
  }

  reloadStreams() {
    this.infos.clear()
    this.engine.setNext(null)
    this.prepareNext()
  }
}
