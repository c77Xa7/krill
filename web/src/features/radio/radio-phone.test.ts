import { player } from '@/features/player'
import { listStations, type Station } from '@/features/radio/api'
import { isOn, playRadio, radio, stop } from '@/features/radio/radio-player'
import type * as platform from '@/lib/platform'
import type { NativeRadio } from '@/lib/platform'

// On Android the phone's player plays the stations (decision 245); this page follows it.
const phone = vi.hoisted(() => {
  const now: { radio: NativeRadio } = { radio: { id: null, status: 'paused' } }
  const handlers: Record<string, (e: unknown) => void> = {}
  return {
    now,
    tell(r: NativeRadio) {
      now.radio = r
      handlers.radio(r)
    },
    plugin: new Proxy(
      {
        addListener: vi.fn(async (event: string, h: (e: unknown) => void) => void (handlers[event] = h)),
        getRadio: vi.fn(async () => now.radio),
        playStation: vi.fn(async ({ id }: { id: number }) => (now.radio = { id, status: 'loading' })),
        stopStation: vi.fn(async () => undefined),
      } as Record<string, unknown>,
      { get: (t, k: string) => (t[k] ??= vi.fn(async () => ({}))) },
    ) as unknown as platform.KrillPlayerPlugin,
  }
})
vi.mock('@/lib/platform', async (load) => ({
  ...(await load<typeof platform>()),
  KrillPlayer: phone.plugin,
  isNative: () => true,
}))
vi.mock('@/features/radio/api', () => ({
  listStations: vi.fn(async () => [station(1), station(2)]),
  nowPlaying: vi.fn(async () => ({ title: null })),
  playStation: vi.fn(),
}))

const station = (id: number) => ({ id, name: `FM ${id}`, codec: 'AAC', image_url: null }) as Station

afterEach(() => {
  stop()
  phone.now.radio = { id: null, status: 'paused' }
})

it('hands the station to the phone’s player and shows what that does', async () => {
  const sound = vi.spyOn(window, 'Audio')
  await playRadio(station(1))
  expect(phone.plugin.playStation).toHaveBeenCalledWith(
    expect.objectContaining({ id: 1, name: 'FM 1', contentType: 'audio/aac' }),
  )
  expect(sound).not.toHaveBeenCalled() // a locked phone would silence it
  expect(radio.get()).toMatchObject({ station: { id: 1 }, status: 'loading' })
  phone.tell({ id: 1, status: 'playing' })
  expect(isOn(radio.get(), 1)).toBe(true)
  phone.tell({ id: 1, status: 'paused' }) // from the lock screen
  expect(isOn(radio.get(), 1)).toBe(false)
  expect(radio.get().station?.id).toBe(1)
})

it('follows a station picked in the car or the notification, and a track that takes over', async () => {
  phone.tell({ id: 2, status: 'playing' })
  await vi.waitFor(() => expect(radio.get()).toMatchObject({ station: { id: 2 }, status: 'playing' }))
  phone.tell({ id: null, status: 'paused' })
  expect(radio.get().station).toBeNull()
  expect(phone.plugin.stopStation).not.toHaveBeenCalled() // the track plays on
})

it('does not bring back a station that is gone by the time it is looked up', async () => {
  phone.tell({ id: 2, status: 'playing' })
  phone.tell({ id: null, status: 'paused' })
  await vi.waitFor(() => expect(listStations).toHaveBeenCalled())
  await new Promise((r) => setTimeout(r, 0))
  expect(radio.get().station).toBeNull()
  expect(player.getState().status).not.toBe('playing')
})
