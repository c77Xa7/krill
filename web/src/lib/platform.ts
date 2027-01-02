/**
 * The Android shell (M10). In a browser none of this is used: `isNative()` is false and the plugin
 * is never called. The Kotlin side is in the Android app's own repository.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isTauri } from '@tauri-apps/api/core'

import type { EngineEvent, EngineSource, EngineStatus } from '@/features/player/engine'
import type { ReplayGainTags } from '@/features/player/rules'
import type { DevicePrefs } from '@/features/transcode/api'

import { createStoredValue } from './store'

/** A Cloudflare Access service token, for a server behind Access. */
export interface AccessKey {
  id: string
  secret: string
}

/** What the native player and Android Auto need to reach the server on their own. */
export interface NativeSession {
  serverUrl: string | null
  /** A device token (never a session token), kept in Android encrypted storage. */
  token: string | null
  /** Kept in the same encrypted storage. Always null outside the Android app. */
  access: AccessKey | null
  prefs: DevicePrefs
  /** The signed-in profile, once known: changes made offline wait for each profile apart. */
  profile?: number | null
}

/** What the service is playing, for a web view that starts while music plays (queue sync). */
export interface NativeState {
  key: string | null
  position: number
  status: EngineStatus
}

export interface NativeNetwork {
  online: boolean
  /** Mobile data or another network paid by use (the "mobile data only" transcode policy). */
  metered: boolean
}

/** A track as the web app passes it to a download: a track row plus what the download will be. */
export interface DownloadTrack {
  id: number
  title: string | null
  file_name: string
  artist: string | null
  album: string | null
  album_id: number | null
  duration: number | null
  has_art: boolean
  format: string
  rating?: number | null
  /** "Original · FLAC 16/44.1" or "Transcoded · FLAC → Opus 160 kbps". */
  label: string
}

export interface DownloadCollection {
  kind: 'album' | 'playlist'
  id: number
  title: string
  subtitle?: string | null
}

export type DownloadState = 'queued' | 'downloading' | 'done' | 'failed' | 'paused' | 'missing'

export interface DownloadedTrack extends DownloadTrack {
  transcoded: boolean
  state: DownloadState
  /** Percent, 0..100. */
  progress: number
  bytes: number
}

export interface DownloadList {
  tracks: DownloadedTrack[]
  collections: {
    /** `played`: kept by "Keep played music". */
    kind: 'album' | 'playlist' | 'tracks' | 'played'
    id: number
    title: string
    subtitle: string | null
    tracks: number[]
  }[]
  bytes: number
  freeBytes: number
  wifiOnly: boolean
  /** Bytes "Keep played music" may take; 0 is off. */
  keepPlayed: number
  /** Downloads wait for Wi-Fi (or any network). */
  waitingForNetwork: boolean
}

export interface LocalSource {
  url: string
  label: string
  transcoded: boolean
  duration: number | null
  replaygain: ReplayGainTags | null
}

export interface BitPerfect {
  /** Android 14 or newer. */
  supported: boolean
  enabled: boolean
  /** The USB DAC the music goes to, if one is connected. */
  device: string | null
  /** The sample rates it takes bit-perfect. None: the phone does not offer it for this DAC. */
  rates: number[]
  playing: { rate: number; bits: number } | null
}

export interface NativeCast {
  state: 'unavailable' | 'no-devices' | 'not-connected' | 'connecting' | 'connected'
  device: string | null
}

/** The station in the phone's player; `id` is null without one. */
export interface NativeRadio {
  id: number | null
  status: 'loading' | 'playing' | 'paused' | 'error'
}

export interface KrillPlayerPlugin {
  getSession(): Promise<NativeSession>
  setSession(session: NativeSession): Promise<void>
  /** Signing in with a fingerprint or face (lib/biometrics.ts). `problem`: why not, or null. */
  biometricStatus(): Promise<{ problem: string | null }>
  biometricCreate(options: { id: string }): Promise<{ publicKey: string }>
  biometricSign(options: { id: string; challenge: string }): Promise<{ signature: string }>
  biometricDelete(options: { id: string }): Promise<void>
  /** Whether a mix picked in Android Auto may open in SoundCloud, Mixcloud or YouTube Music, and
   * Android's page where the user allows it. */
  carMixes(): Promise<{ allowed: boolean }>
  allowCarMixes(): Promise<void>
  /** Whether Google Play has a newer version; false for an app installed in another way. */
  updateAvailable(): Promise<{ available: boolean }>
  /** The app without a server: its stations and mixes (JSON lists), for Android Auto. */
  setLocal(options: { stations: string; mixes: string }): Promise<void>
  loadSource(options: { source: EngineSource; autoplay: boolean; startAt: number }): Promise<void>
  /** The next track and the ones after it. `after`: the item they follow, so a list made before the
   * player moved on is ignored. */
  setNext(options: {
    source: EngineSource | null
    later: EngineSource[]
    after: string | null
  }): Promise<void>
  play(): Promise<void>
  pause(): Promise<void>
  stop(): Promise<void>
  seek(options: { seconds: number }): Promise<void>
  setGain(options: { key: string; gain: number }): Promise<void>
  /** Linear 0..1, already shaped and muted by the engine. */
  setVolume(options: { volume: number }): Promise<void>
  /** Kept on the phone, so it also applies to what Android Auto plays (M14). Null is off. */
  setEqualizer(options: { curve: { preamp: number; gains: number[] } | null }): Promise<void>
  /** Kept on the phone for what Android Auto plays. */
  setPlayback(options: { crossfade: number; autoDj: boolean }): Promise<void>
  /** Bit-perfect output to a USB DAC; also for what Android Auto plays. */
  getBitPerfect(): Promise<BitPerfect>
  setBitPerfect(options: { enabled: boolean }): Promise<void>
  /** The sleep timer: pause at this time (ms since 1970), whatever plays. Null is off. */
  setSleep(options: { at: number | null }): Promise<void>
  getState(): Promise<NativeState>
  getNetwork(): Promise<NativeNetwork>
  download(options: {
    tracks: DownloadTrack[]
    transcoded: boolean
    collection?: DownloadCollection
  }): Promise<void>
  getDownloads(): Promise<DownloadList>
  removeDownloads(options: { collection?: { kind: string; id: number }; trackIds?: number[] }): Promise<void>
  removeAllDownloads(): Promise<void>
  setWifiOnly(options: { wifiOnly: boolean }): Promise<void>
  setKeepPlayed(options: { bytes: number }): Promise<void>
  /** Saves a file from the server in the phone's Downloads folder (Android's own downloader). */
  saveFile(options: { url: string; name: string }): Promise<void>
  /** Saves a file made by the web app (base64) in the phone's Downloads folder. */
  saveData(options: { data: string; name: string; type: string }): Promise<void>
  /** Puts a PNG (base64) on Android's clipboard, which a web view may not. */
  copyImage(options: { data: string }): Promise<void>
  /** The image on Android's clipboard, which a web view may not read; null when it holds none. */
  readClipboardImage(): Promise<{ image: { type: string; data: string } | null }>
  localSource(options: { trackId: number }): Promise<{ source: LocalSource | null }>
  /** A rating change to send now or when the server is reachable again (T11.4). */
  queueChange(options: {
    trackId: number
    values: { rating?: number | null; loved?: boolean }
    changedAt: string
  }): Promise<void>
  getPending(): Promise<{ count: number }>
  /** What the phone keeps of the server it uses now: downloaded tracks, and plays and ratings of
   * every profile not sent yet. */
  getKept(): Promise<{ downloads: number; changes: number }>
  /** Before going to another server: stops playing and removes all of that. */
  leaveServer(): Promise<void>
  /** Chromecast (decision 141): the Cast state and the device picker. */
  getCast(): Promise<NativeCast>
  showCastDialog(): Promise<void>
  /** Radio, in the phone's player like tracks, and on a Chromecast while one is connected. */
  playStation(options: {
    id: number
    name: string
    title: string | null
    hasImage: boolean
    /** Its picture's own address, for a Chromecast. */
    image: string | null
    contentType: string
  }): Promise<NativeRadio>
  stopStation(): Promise<void>
  getRadio(): Promise<NativeRadio>
  addListener(event: 'engine', handler: (e: EngineEvent) => void): Promise<PluginListenerHandle>
  addListener(event: 'network', handler: (e: NativeNetwork) => void): Promise<PluginListenerHandle>
  addListener(event: 'downloads', handler: () => void): Promise<PluginListenerHandle>
  addListener(event: 'pending', handler: (e: { count: number }) => void): Promise<PluginListenerHandle>
  addListener(event: 'bitPerfect', handler: (e: BitPerfect) => void): Promise<PluginListenerHandle>
  addListener(event: 'cast', handler: (e: NativeCast) => void): Promise<PluginListenerHandle>
  addListener(event: 'radio', handler: (e: NativeRadio) => void): Promise<PluginListenerHandle>
  /** Text shared to Krill from another app; one shared before anything listens waits for it. */
  addListener(event: 'shared', handler: (e: { text: string }) => void): Promise<PluginListenerHandle>
}

export const isNative = (): boolean => Capacitor.isNativePlatform()

/** The Windows or Linux app (M12, lib/desktop.ts): Tauri, with the web player. */
export const isDesktop = (): boolean => isTauri()

/** What the desktop app runs on. */
export const desktopSystem = () => (/Linux/.test(navigator.userAgent) ? 'Linux' : 'Windows')

/** An app shell (Android, Windows or Linux) that keeps a device token outside the web view. */
export const isAppShell = (): boolean => isNative() || isDesktop()

export const KrillPlayer = registerPlugin<KrillPlayerPlugin>('KrillPlayer')

/** A Storage that lives only in memory: on Android the token's real home is the keystore. */
export function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const m = new Map<string, string>()
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

/** The phone's network as Android reports it (kept up to date by `startNativeSession`). */
export const nativeNetwork = createStoredValue<NativeNetwork>(
  'krill.network',
  { online: true, metered: false },
  memoryStorage(),
)
