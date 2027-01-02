import { useSyncExternalStore } from 'react'

import { absolute, player } from '@/features/player'
import { cast, castLive, stopLive } from '@/features/player/cast'
import { listStations, nowPlaying, playStation, type Station } from '@/features/radio/api'
import { accessKeyStore } from '@/lib/connection'
import { KrillPlayer, isNative, type NativeRadio } from '@/lib/platform'
import { onOtherProfile } from '@/lib/profile'
import { toast } from '@/lib/toast'

/** Live radio through the server's stream relay. It sits beside the track player rather than
 * in its queue: a station has no duration, seeking or next track. Starting one pauses the track
 * player, and playing a track stops the radio.
 *
 * On Android the phone's own player plays it, as it does tracks: a locked phone puts this page to
 * sleep, and an audio element in it with it (decision 245). */
export interface RadioState {
  station: Station | null
  /** Only the phone's player pauses a station: from the lock screen, or for a call. */
  status: 'stopped' | 'loading' | 'playing' | 'paused' | 'error'
  title: string | null
  error: string | null
}

const POLL_MS = 15_000

let state: RadioState = { station: null, status: 'stopped', title: null, error: null }
const listeners = new Set<() => void>()
let audio: HTMLAudioElement | null = null
let poll: ReturnType<typeof setInterval> | undefined
/** The station plays on a Chromecast (decision 141) rather than here. */
let onCast = false

function set(next: Partial<RadioState>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

function element(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio()
    audio.addEventListener('playing', () => set({ status: 'playing', error: null }))
    audio.addEventListener('waiting', () => set({ status: 'loading' }))
    audio.addEventListener('error', () => {
      if (state.station) set({ status: 'error', error: CUT_OFF })
    })
    syncVolume()
  }
  return audio
}

function syncVolume() {
  if (!audio) return
  const s = player.getState()
  audio.volume = s.volume
  audio.muted = s.muted
}

player.subscribe(() => {
  syncVolume()
  // On Android the phone's player says so itself.
  if (!isNative() && state.station && player.getState().status === 'playing') stop()
})

async function refreshTitle() {
  const id = state.station?.id
  if (id == null) return
  try {
    const { title } = await nowPlaying(id)
    if (state.station?.id === id) set({ title: title ?? null })
  } catch {
    // The title is a nicety; playback carries on without it.
  }
}

function pollTitle() {
  clearInterval(poll)
  poll = setInterval(() => void refreshTitle(), POLL_MS)
  setTimeout(() => void refreshTitle(), 3000)
}

const CUT_OFF = 'The station stopped or could not be played.'

/** Stations being handed to the phone's player: until it has the last one, it still tells of the one before. */
let handing = 0

/** What the phone's player says of its station, which Android Auto or the notification may have picked. */
async function follow({ id, status }: NativeRadio) {
  if (handing) return
  if (id === null) {
    if (state.station) clear()
    return
  }
  if (state.station?.id !== id) {
    const station = (await listStations().catch(() => [])).find((s) => s.id === id)
    const now = await KrillPlayer.getRadio()
    if (!station || handing || now.id !== id) return // it has moved on meanwhile, and said so
    status = now.status
    set({ station, title: station.now_playing ?? null })
    pollTitle()
  }
  set({ status, error: status === 'error' ? CUT_OFF : null })
}

async function playOnPhone(station: Station) {
  handing++
  let now: NativeRadio
  try {
    now = await KrillPlayer.playStation({
      id: station.id,
      name: station.name,
      title: station.now_playing ?? null,
      hasImage: !!(station.custom_image || station.image_url),
      image: station.image_url ?? null,
      contentType: contentType(station.codec),
    })
  } finally {
    handing--
  }
  await follow(now)
}

if (isNative()) {
  void KrillPlayer.addListener('radio', (e) => void follow(e))
  // It may have played on while this page was gone.
  void KrillPlayer.getRadio().then(follow, () => undefined)
}

export async function playRadio(station: Station) {
  player.pause()
  onCast = false
  clearInterval(poll)
  set({ station, status: 'loading', title: station.now_playing ?? null, error: null })
  try {
    if (isNative()) {
      await playOnPhone(station)
      if (state.station?.id === station.id) pollTitle()
      return
    }
    const { url, cast_url } = await playStation(station.id)
    if (state.station?.id !== station.id) return
    if (
      await castLive({
        url: absolute(cast_url ?? url),
        title: station.name,
        subtitle: station.now_playing ?? null,
        image: station.image_url ?? null,
        contentType: contentType(station.codec),
      })
    ) {
      silence()
      onCast = true
      set({ status: 'playing' })
    } else {
      const a = element()
      a.src = absolute(streamUrl(url, cast_url))
      await a.play()
    }
    pollTitle()
  } catch (e) {
    // The audio element's own errors are browser jargon; the server's (signing) are readable.
    const message =
      e instanceof DOMException
        ? 'Couldn’t play this station: it may be off air, or its address may be wrong.'
        : e instanceof Error
          ? e.message
          : String(e)
    if (state.station?.id === station.id) set({ status: 'error', error: message })
  }
}

/** Any station but the one playing; never one outside its broadcast hours, unless they all are. */
export function pickStation(stations: Station[], playing: number | undefined): Station | undefined {
  const others = stations.filter((s) => s.id !== playing)
  const live = others.filter((s) => s.online !== false)
  const from = live.length ? live : others
  return from[Math.floor(Math.random() * from.length)]
}

/** Shuffle: plays another station, picked at random. */
export async function shuffleRadio() {
  try {
    const station = pickStation(await listStations(), state.station?.id)
    if (station) await playRadio(station)
    else toast.info('There is no other station to play.')
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e))
  }
}

/** An audio element cannot send the Cloudflare Access key of the Windows and Linux apps, so behind Access it plays
 * the signed link a Chromecast does, under /s/, the one path Access leaves open
 * (docs/share-links.md). `castUrl` is missing from an older server. */
export function streamUrl(url: string, castUrl: string | undefined): string {
  return (accessKeyStore.get() && castUrl) || url
}

function silence() {
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
}

/** The Default Media Receiver wants a media type; the relay passes the station's stream on. */
function contentType(codec: string | null | undefined): string {
  if (/aac/i.test(codec ?? '')) return 'audio/aac'
  if (/ogg|vorbis|opus/i.test(codec ?? '')) return 'audio/ogg'
  return 'audio/mpeg'
}

// The station follows a Cast session: onto the Chromecast when one connects, and back here when
// it ends. On Android the phone's player does this itself.
let wasCasting = false
cast.subscribe(() => {
  if (isNative()) return
  const now = cast.get().state === 'connected'
  if (now === wasCasting) return
  wasCasting = now
  if (state.station && (now || onCast)) void playRadio(state.station)
})

export function stop() {
  silence()
  if (isNative()) void KrillPlayer.stopStation()
  else if (onCast) stopLive()
  onCast = false
  clear()
}

/** Is this station playing, rather than paused or not there? */
export const isOn = (r: RadioState, id: number) => r.station?.id === id && r.status !== 'paused'

function clear() {
  clearInterval(poll)
  set({ station: null, status: 'stopped', title: null, error: null })
}

// Another profile, or another server, has stations of its own.
onOtherProfile(stop)

export const radio = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  },
}

export function useRadio(): RadioState {
  return useSyncExternalStore(radio.subscribe, radio.get, radio.get)
}
