import { useSyncExternalStore } from 'react'

import { call } from '@/features/auth/api'
import { CastEngine, startCasting } from '@/features/player/cast'
import { WebAudioEngine, browserDeps, type Engine } from '@/features/player/engine'
import { OutputEngine } from '@/features/player/exclusive'
import { NativeEngine } from '@/features/player/native-engine'
import {
  QueuePlayer,
  type Player,
  type PlayerState,
  type SavedPlayer,
  type StreamInfo,
} from '@/features/player/player'
import type { PlayableTrack } from '@/features/player/queue'
import { clientPrefs, devicePrefs } from '@/features/transcode/api'
import { getClient, serverUrlStore } from '@/lib/connection'
import { onOtherProfile } from '@/lib/profile'
import {
  KrillPlayer,
  desktopSystem,
  isDesktop,
  isNative,
  nativeNetwork,
  type LocalSource,
} from '@/lib/platform'

const KEY = 'krill.player'

/** Stream URLs come back relative to the server; audio needs them absolute. (A Chromecast's
 * already are when Krill has a public address.) */
export function absolute(url: string): string {
  if (/^https?:/.test(url)) return url
  const base = serverUrlStore.get() ?? ''
  return base && base !== window.location.origin ? base.replace(/\/$/, '') + url : url
}

// In the browser the Web Audio engine plays behind the cast engine, which hands over to a
// Chromecast while one is connected (decision 141). Android casts natively. The Windows app can
// play past Windows' mixer instead (decision 242).
function computerEngine(): Engine {
  const web = new WebAudioEngine(browserDeps())
  return isDesktop() && desktopSystem() === 'Windows' ? new OutputEngine(web) : web
}
const castEngine = isNative() ? null : new CastEngine(computerEngine())
const nativeEngine = castEngine ? null : new NativeEngine(KrillPlayer)

function createPlayer(): Player {
  return new QueuePlayer(
    (castEngine ?? nativeEngine) as Engine,
    {
      streamInfo: async (trackId) => {
        // A downloaded track plays from the phone, with no server needed (T11.3); a Chromecast
        // cannot open it there.
        const local =
          nativeEngine && !nativeEngine.casting ? (await KrillPlayer.localSource({ trackId })).source : null
        if (local) return localInfo(local)
        const info = await call(
          getClient().POST('/api/tracks/{track_id}/stream', {
            params: { path: { track_id: trackId } },
            body: clientPrefs(),
          }),
        )
        return {
          ...info,
          url: absolute(info.url),
          cast_url: absolute(info.cast_url ?? info.url), // none from a server older than this app
          art_url: absolute(info.art_url),
        }
      },
      similar: async (from, exclude) =>
        (await call(getClient().POST('/api/tracks/similar', { body: { ...from, exclude, limit: 25 } }))).map(
          playable,
        ),
      // On Android the native player counts plays (also from Android Auto and with the app
      // closed) and sends them, offline ones later (T11.1, T11.4).
      reportPlay: async (trackId, kind, seconds) => {
        if (isNative()) return
        await call(
          getClient().POST('/api/plays', { body: { track_id: trackId, kind, played_seconds: seconds } }),
        )
      },
    },
    {
      load: () => {
        try {
          return JSON.parse(localStorage.getItem(KEY) ?? 'null') as SavedPlayer | null
        } catch {
          return null
        }
      },
      save: (s) => localStorage.setItem(KEY, JSON.stringify(s)),
    },
  )
}

function localInfo(s: LocalSource): StreamInfo {
  return {
    url: s.url,
    expires_at: '9999-12-31T00:00:00Z',
    duration: s.duration,
    source: { transcoded: s.transcoded, label: s.label },
    replaygain: s.replaygain ?? { track_gain: null, track_peak: null, album_gain: null, album_peak: null },
  }
}

/** The app's one player. Every component goes through the Player interface. */
export const player: Player = createPlayer()
devicePrefs.subscribe(() => player.reloadStreams())
// "On mobile data only": the tracks waiting in the player were chosen for the other network.
// shortcut: a sleeping web app hears of it when it wakes, so up to 20 tracks keep the old choice
// (their label still says which). Choose in the Kotlin resolver if that matters.
let metered = nativeNetwork.get().metered
nativeNetwork.subscribe(() => {
  const now = nativeNetwork.get().metered
  if (now === metered) return
  metered = now
  if (devicePrefs.get().policy === 'mobile') player.reloadStreams()
})
startCasting(castEngine)
if (isNative()) {
  // Android Auto plays by itself, with the same settings.
  let sent = ''
  const send = () => {
    const { crossfade, autoDj } = player.getState()
    if (sent === (sent = `${crossfade} ${autoDj}`)) return
    KrillPlayer.setPlayback({ crossfade, autoDj }).catch(() => undefined)
  }
  player.subscribe(send)
  send()
}
// Another profile has a queue of its own.
onOtherProfile(() => player.clear())

export function usePlayer(): PlayerState {
  return useSyncExternalStore(player.subscribe, player.getState, player.getState)
}

/** The fields the player keeps from any track row the UI has. */
export function playable(t: {
  id: number
  title?: string | null
  file_name: string
  artist?: string | null
  album?: string | null
  album_id?: number | null
  duration?: number | null
  has_art?: boolean
  format: string
}): PlayableTrack {
  return {
    id: t.id,
    title: t.title ?? null,
    file_name: t.file_name,
    artist: t.artist ?? null,
    album: t.album ?? null,
    album_id: t.album_id ?? null,
    duration: t.duration ?? null,
    has_art: t.has_art ?? false,
    format: t.format,
  }
}
