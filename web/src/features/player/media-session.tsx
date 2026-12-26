import { useEffect } from 'react'

import { fetchArt } from '@/features/library/api'
import { player, usePlayer } from '@/features/player'
import { current } from '@/features/player/queue'
import { isNative } from '@/lib/platform'

// On Android the native Media3 session owns the notification and lock screen instead.
const session = (): MediaSession | null =>
  !isNative() && typeof navigator !== 'undefined' && 'mediaSession' in navigator
    ? navigator.mediaSession
    : null

/** Media keys, lock screen and OS media controls through the Media Session API. Renders nothing. */
export function MediaSession() {
  const s = usePlayer()
  const t = current(s.queue)?.track

  useEffect(() => {
    const ms = session()
    if (!ms) return
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => void player.play()],
      ['pause', () => player.pause()],
      ['previoustrack', () => void player.previous()],
      ['nexttrack', () => void player.next()],
      ['seekto', (d) => d.seekTime != null && player.seek(d.seekTime)],
      ['seekbackward', (d) => player.seek(Math.max(0, player.getState().position - (d.seekOffset ?? 10)))],
      ['seekforward', (d) => player.seek(player.getState().position + (d.seekOffset ?? 10))],
      ['stop', () => player.pause()],
    ]
    for (const [action, fn] of handlers) {
      try {
        ms.setActionHandler(action, fn)
      } catch {
        // the browser doesn't support this action
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          ms.setActionHandler(action, null)
        } catch {
          // as above
        }
      }
    }
  }, [])

  useEffect(() => {
    const ms = session()
    if (!ms) return
    if (!t) {
      ms.metadata = null
      return
    }
    let src: string | null = null
    let live = true
    const set = () => {
      if (!live) return
      ms.metadata = new MediaMetadata({
        title: t.title ?? t.file_name,
        artist: t.artist ?? '',
        album: t.album ?? '',
        artwork: src ? [{ src, sizes: '512x512' }] : [],
      })
    }
    set()
    fetchArt(t.album_id ? 'album' : 'track', t.album_id ?? t.id, 512).then(
      (blob) => {
        src = URL.createObjectURL(blob)
        set()
      },
      () => undefined,
    )
    return () => {
      live = false
      if (src) URL.revokeObjectURL(src)
    }
  }, [t])

  useEffect(() => {
    const ms = session()
    if (!ms) return
    ms.playbackState = s.status === 'playing' ? 'playing' : t ? 'paused' : 'none'
  }, [s.status, t])

  useEffect(() => {
    const ms = session()
    if (!ms?.setPositionState || !s.duration) return
    try {
      ms.setPositionState({
        duration: s.duration,
        position: Math.min(s.position, s.duration),
        playbackRate: 1,
      })
    } catch {
      // invalid state while a track is changing
    }
  }, [s.duration, s.position])

  return null
}
