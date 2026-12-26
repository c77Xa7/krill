/** Play counting (T6.5) and ReplayGain (T6.3). Pure, so they are unit tested. */

export const PLAY_FRACTION = 0.5
export const PLAY_SECONDS = 240

/** Seconds of listening after which a play counts: half the track or four minutes. */
export function playThreshold(duration: number | null | undefined): number {
  if (!duration || duration <= 0) return PLAY_SECONDS
  return Math.min(duration * PLAY_FRACTION, PLAY_SECONDS)
}

/**
 * Counts listening time for the current track. Seeking does not count as listening: only small
 * forward steps between time updates are added.
 */
export class ListenTracker {
  listened = 0
  reported = false
  private last: number | null = null

  readonly trackId: number
  readonly duration: number | null

  constructor(trackId: number, duration: number | null) {
    this.trackId = trackId
    this.duration = duration
  }

  /** Feed the playback position; returns true once, when the play should be reported. */
  tick(position: number): boolean {
    if (this.last !== null) {
      const step = position - this.last
      if (step > 0 && step < 2) this.listened += step
    }
    this.last = position
    if (!this.reported && this.listened >= playThreshold(this.duration)) {
      this.reported = true
      return true
    }
    return false
  }

  /** After a pause or seek the next step is not listening time. */
  reset() {
    this.last = null
  }

  /** On leaving the track by the user's choice: a skip when it never counted as a play. */
  isSkip(): boolean {
    return !this.reported && this.listened > 0
  }
}

export type ReplayGainMode = 'off' | 'track' | 'album'

export interface ReplayGainTags {
  track_gain: number | null
  track_peak: number | null
  album_gain: number | null
  album_peak: number | null
}

export interface ReplayGainSettings {
  mode: ReplayGainMode
  /** dB added to tracks that have ReplayGain. */
  preamp: number
  /** Lower the gain so the peak never goes over full scale. */
  preventClipping: boolean
}

export const defaultReplayGain: ReplayGainSettings = { mode: 'track', preamp: 0, preventClipping: true }

/** Linear gain for a track. Album mode falls back to track values; no tags means unity gain. */
export function replayGainFactor(tags: ReplayGainTags | null | undefined, s: ReplayGainSettings): number {
  if (!tags || s.mode === 'off') return 1
  const album = s.mode === 'album' && tags.album_gain !== null
  const gain = album ? tags.album_gain : (tags.track_gain ?? tags.album_gain)
  const peak = album ? tags.album_peak : tags.track_peak
  if (gain === null) return 1
  let factor = 10 ** ((gain + s.preamp) / 20)
  if (s.preventClipping && peak && peak > 0) factor = Math.min(factor, 1 / peak)
  return factor
}

/** A stream's label for a small tag: "FLAC 16/44.1", or "Transcoded · Opus". */
export const shortSource = (label: string) =>
  label.replace(/^Original · /, '').replace(/^(Transcoded · ).*→ (\S+).*$/, '$1$2')
