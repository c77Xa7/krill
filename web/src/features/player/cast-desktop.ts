/**
 * Casting in the Windows app: the parts of Google's Cast SDK that `CastEngine` uses (`CastSdk`), over the
 * app's own sender (apps/windows/src-tauri/src/cast). WebView2 has the SDK but no device picker.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

import { createMemoryValue } from '@/lib/store'
import { toast } from '@/lib/toast'

import type { CastSdk, RemotePlayer } from './cast'

export interface CastDevice {
  id: string
  name: string
  model: string
}

/** What a search did (search.rs). */
export interface CastSearch {
  devices: CastDevice[]
  /** This PC's addresses. */
  from: string[]
  windows: number
  answers: number
  open: number | null
}

/** The `cast` event (mod.rs). */
export type DesktopCastEvent =
  | { type: 'devices'; devices: CastDevice[] }
  | { type: 'session'; device: CastDevice | null }
  | { type: 'volume'; level: number; muted: boolean }
  | { type: 'media'; playerState: string; idleReason: string | null; currentTime: number }

type Control = { do: 'play' | 'pause' | 'stop' } | { do: 'seek' | 'volume' | 'mute'; to: number | boolean }

export interface CastBridge {
  listen(handler: (e: DesktopCastEvent) => void): Promise<unknown>
  /** Starts the search; answers with what is known already. */
  start(): Promise<DesktopCastEvent[]>
  /** Searches for some seconds; devices are told as they are found, and all of them at the end. */
  search(): Promise<CastSearch>
  connect(id: string): Promise<void>
  load(media: object, autoplay: boolean, currentTime: number): Promise<void>
  control(control: Control): Promise<void>
  end(): Promise<void>
}

const tauri: CastBridge = {
  listen: (handler) => listen<DesktopCastEvent>('cast', (e) => handler(e.payload)),
  start: () => invoke('cast_start'),
  search: () => invoke('cast_search'),
  connect: (id) => invoke('cast_connect', { id }),
  load: (media, autoplay, currentTime) => invoke('cast_load', { media, autoplay, currentTime }),
  control: (control) => invoke('cast_control', { control }),
  end: () => invoke('cast_end'),
}

/** For the device picker (cast-picker.tsx). */
export const castDevices = createMemoryValue<CastDevice[]>([])
export const pickerOpen = createMemoryValue(false)
/** The last whole search since the picker opened, or why it failed; null while the first one runs. */
export const lastSearch = createMemoryValue<CastSearch | string | null>(null)
export const pickDevice = createMemoryValue<(device: CastDevice) => void>(() => undefined)

class MediaInfo {
  streamType = 'BUFFERED'
  duration: number | null = null
  metadata: object | null = null
  readonly contentId: string
  readonly contentType: string
  constructor(contentId: string, contentType: string) {
    this.contentId = contentId
    this.contentType = contentType
  }
}

class LoadRequest {
  autoplay = true
  currentTime = 0
  readonly media: MediaInfo
  constructor(media: MediaInfo) {
    this.media = media
  }
}

const EVENTS = { state: 'state', connected: 'connected', time: 'time', player: 'player' }

export async function desktopCastSdk(bridge: CastBridge = tauri): Promise<CastSdk> {
  const handlers: Record<string, ((e: object) => void)[]> = {}
  const on = (type: string, handler: (e: object) => void) => void (handlers[type] ??= []).push(handler)
  const fire = (type: string) => handlers[type]?.forEach((h) => h({}))

  let device: CastDevice | null = null
  let connecting = false
  let idleReason: string | null = null
  let duration = Infinity
  const remote: RemotePlayer = {
    isConnected: false,
    isPaused: false,
    isMuted: false,
    currentTime: 0,
    volumeLevel: 1,
    playerState: null,
  }

  // The device only reports changes, so the seconds in between are counted here.
  let since = { time: 0, at: 0 }
  const mark = (time: number) => {
    since = { time, at: performance.now() }
    remote.currentTime = time
  }
  setInterval(() => {
    if (remote.playerState !== 'PLAYING') return
    remote.currentTime = Math.min(duration, since.time + (performance.now() - since.at) / 1000)
    fire(EVENTS.time)
  }, 1000)

  const send = (control: Control) => void bridge.control(control).catch(() => undefined)

  function receive(e: DesktopCastEvent) {
    switch (e.type) {
      case 'devices':
        castDevices.set(e.devices)
        return fire(EVENTS.state)
      case 'session':
        device = e.device
        remote.isConnected = device !== null
        if (!device) remote.playerState = null
        fire(EVENTS.state)
        return fire(EVENTS.connected)
      case 'volume':
        remote.volumeLevel = e.level
        remote.isMuted = e.muted
        return
      case 'media':
        remote.playerState = e.playerState
        remote.isPaused = e.playerState === 'PAUSED'
        idleReason = e.idleReason
        if (e.playerState !== 'IDLE') {
          mark(e.currentTime)
          fire(EVENTS.time)
        }
        return fire(EVENTS.player)
    }
  }

  pickDevice.set((picked) => {
    pickerOpen.set(false)
    connecting = true
    fire(EVENTS.state)
    void bridge
      .connect(picked.id)
      .catch((e: unknown) => toast.error(String(e)))
      .finally(() => {
        connecting = false
        fire(EVENTS.state)
      })
  })

  let opened = 0
  async function openPicker() {
    const mine = ++opened
    lastSearch.set(null)
    pickerOpen.set(true)
    while (pickerOpen.get() && mine === opened) {
      try {
        const search = await bridge.search()
        receive({ type: 'devices', devices: search.devices })
        if (mine === opened) lastSearch.set(search)
      } catch (e) {
        if (mine === opened) lastSearch.set(String(e))
      }
      await new Promise((r) => setTimeout(r, 5000))
    }
  }

  const session = {
    async loadMedia(req: object) {
      const { media, autoplay, currentTime } = req as LoadRequest
      duration = media.duration ?? Infinity
      try {
        await bridge.load(media, autoplay, currentTime)
        return undefined
      } catch (e) {
        return String(e)
      }
    },
    getMediaSession: () => ({ idleReason }),
    getCastDevice: () => ({ friendlyName: device?.name ?? '' }),
  }
  const context = {
    setOptions: () => undefined,
    addEventListener: on,
    getCastState: () =>
      device
        ? 'CONNECTED'
        : connecting
          ? 'CONNECTING'
          : castDevices.get().length
            ? 'NOT_CONNECTED'
            : 'NO_DEVICES_AVAILABLE',
    getCurrentSession: () => (device ? session : null),
    requestSession: async () => void (connecting || openPicker()),
    endCurrentSession: () => void bridge.end().catch(() => undefined),
  }
  const controller = {
    addEventListener: on,
    playOrPause: () => send({ do: remote.isPaused ? 'play' : 'pause' }),
    stop: () => send({ do: 'stop' }),
    seek: () => {
      mark(remote.currentTime)
      send({ do: 'seek', to: remote.currentTime })
    },
    setVolumeLevel: () => send({ do: 'volume', to: remote.volumeLevel }),
    muteOrUnmute: () => {
      remote.isMuted = !remote.isMuted
      send({ do: 'mute', to: remote.isMuted })
    },
  }

  // First listening, then asking: nothing falls in between.
  await bridge.listen(receive)
  const known = await bridge.start()
  setTimeout(() => known.forEach(receive)) // once the engine has this SDK and its handlers are on

  return {
    cast: {
      framework: {
        CastContext: { getInstance: () => context },
        CastContextEventType: { CAST_STATE_CHANGED: EVENTS.state },
        RemotePlayer: function () {
          return remote
        } as unknown as new () => RemotePlayer,
        RemotePlayerController: function () {
          return controller
        } as unknown as CastSdk['cast']['framework']['RemotePlayerController'],
        RemotePlayerEventType: {
          IS_CONNECTED_CHANGED: EVENTS.connected,
          CURRENT_TIME_CHANGED: EVENTS.time,
          PLAYER_STATE_CHANGED: EVENTS.player,
        },
      },
    },
    chrome: {
      cast: {
        AutoJoinPolicy: { ORIGIN_SCOPED: 'origin_scoped' },
        Image: class {
          readonly url: string
          constructor(url: string) {
            this.url = url
          }
        },
        media: {
          DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
          MediaInfo,
          MusicTrackMediaMetadata: class {
            readonly metadataType = 3
            title?: string
          },
          GenericMediaMetadata: class {
            readonly metadataType = 0
            title?: string
          },
          LoadRequest: LoadRequest as unknown as CastSdk['chrome']['cast']['media']['LoadRequest'],
          StreamType: { BUFFERED: 'BUFFERED', LIVE: 'LIVE' },
          IdleReason: { FINISHED: 'FINISHED', ERROR: 'ERROR' },
        },
      },
    },
  }
}
