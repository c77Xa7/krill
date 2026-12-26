import type { Schemas } from '@krill/api-client'
import { useSyncExternalStore } from 'react'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'
import { isNative, nativeNetwork } from '@/lib/platform'
import { createStoredValue } from '@/lib/store'

export type ClientPrefs = Schemas['ClientPrefs']
export type TranscodeSettings = Schemas['TranscodeSettings']
export type DevicePrefs = Omit<ClientPrefs, 'metered'>
export type Format = NonNullable<ClientPrefs['format']>
export type Bitrate = NonNullable<ClientPrefs['bitrate']>

export const FORMATS: [Format, string][] = [
  ['opus', 'Opus'],
  ['aac', 'AAC'],
  ['mp3', 'MP3'],
]
export const BITRATES: Bitrate[] = [96, 128, 160, 192, 256, 320]

/** This device's own transcode policy (T9.1). Never until the user picks another. */
export const devicePrefs = createStoredValue<DevicePrefs>('krill.transcode', { policy: 'never' })

export function useDevicePrefs(): DevicePrefs {
  return useSyncExternalStore(devicePrefs.subscribe, devicePrefs.get, devicePrefs.get)
}

/** What this device sends with stream requests: its policy, and whether it is on mobile data
 * (Android says so; in a browser only the Network Information API can tell). */
export function clientPrefs(prefs: DevicePrefs = devicePrefs.get()): ClientPrefs {
  if (isNative()) return { ...prefs, metered: nativeNetwork.get().metered }
  const conn = (navigator as Navigator & { connection?: { type?: string } }).connection
  return { ...prefs, metered: conn?.type === 'cellular' }
}

const api = () => getClient()

export const getTranscodeSettings = () => call(api().GET('/api/transcode/settings'))
export const putTranscodeSettings = (body: TranscodeSettings) =>
  call(api().PUT('/api/transcode/settings', { body }))
export const getTranscodeStatus = () => call(api().GET('/api/transcode/status'))
export const getDecisions = (trackIds: number[], prefs: ClientPrefs) =>
  call(api().POST('/api/transcode/decisions', { body: { track_ids: trackIds, prefs } }))
