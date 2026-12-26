import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { CastEngine, cast } from './cast'
import {
  desktopCastSdk,
  pickerOpen,
  type CastBridge,
  type CastSearch,
  type DesktopCastEvent,
} from './cast-desktop'
import { CastPicker } from './cast-picker'
import type { Engine, EngineEvent, EngineSource } from './engine'

const speaker = { id: 'a', name: 'Kitchen', model: 'Chromecast Audio' }
const nothing: CastSearch = { devices: [], from: ['192.0.2.5'], windows: 0, answers: 0, open: 0 }
const src: EngineSource = {
  key: 'k1',
  trackId: 1,
  url: 'https://krill.test/api/stream/1',
  castUrl: 'https://krill.test/s/cast/stream/1',
  duration: 200,
  gain: 1,
  contentType: 'audio/flac',
  meta: { title: 'Song', artist: 'Artist', album: 'Album', artTrackId: 1, badge: null, artUrl: null },
}

/** The player's cast engine on the app's own sender, with the Rust side played by the test. */
async function rig(known: DesktopCastEvent[] = [{ type: 'devices', devices: [speaker] }]) {
  let tell: (e: DesktopCastEvent) => void = () => undefined
  const bridge = {
    listen: vi.fn(async (h: typeof tell) => void (tell = h)),
    start: vi.fn(async () => known),
    search: vi.fn(async (): Promise<CastSearch> => ({ ...nothing, devices: [speaker] })),
    connect: vi.fn(async () => tell({ type: 'session', device: speaker })),
    load: vi.fn<CastBridge['load']>(async () => undefined),
    control: vi.fn(async () => undefined),
    end: vi.fn(async () => tell({ type: 'session', device: null })),
  } satisfies CastBridge
  let local: (e: EngineEvent) => void = () => undefined
  const engine = new CastEngine({
    position: 42,
    load: vi.fn(async () => local({ type: 'status', status: 'playing' })),
    pause: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setNext: vi.fn(),
    setGain: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setEqualizer: vi.fn(),
    listen: (h) => {
      local = h
      return () => undefined
    },
  } satisfies Engine)
  const events: EngineEvent[] = []
  engine.listen((e) => events.push(e))
  engine.connect(await desktopCastSdk(bridge))
  await new Promise((r) => setTimeout(r))
  return { bridge, engine, events, tell: (e: DesktopCastEvent) => tell(e) }
}

describe('casting in the Windows app', () => {
  it('picks a device and hands over the playing track where it was', async () => {
    const { bridge, engine, events } = await rig()
    expect(cast.get().state).toBe('not-connected')
    await engine.load(src, { autoplay: true })
    render(<CastPicker />)
    engine.requestSession()
    await userEvent.click(await screen.findByRole('button', { name: /Kitchen/ }))
    expect(bridge.connect).toHaveBeenCalledWith('a')
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'status', status: 'playing' }))
    expect(cast.get()).toEqual({ state: 'connected', device: 'Kitchen', reason: null })
    expect(pickerOpen.get()).toBe(false)
    const [media, autoplay, time] = bridge.load.mock.calls[0]
    expect([autoplay, time]).toEqual([true, 42])
    // What goes over the wire: the Cast protocol's MediaInformation.
    expect(JSON.parse(JSON.stringify(media))).toEqual({
      contentId: 'https://krill.test/s/cast/stream/1',
      contentType: 'audio/flac',
      streamType: 'BUFFERED',
      duration: 200,
      metadata: {
        metadataType: 3,
        title: 'Song',
        artist: 'Artist',
        albumName: 'Album',
        subtitle: 'Artist',
        images: [],
      },
    })
  })

  it('opens the picker before anything is found, and lists what answers', async () => {
    const { bridge, engine, tell } = await rig([{ type: 'devices', devices: [] }])
    let finish: (search: CastSearch) => void = () => undefined
    bridge.search.mockReturnValueOnce(new Promise((r) => (finish = r)))
    render(<CastPicker />)
    engine.requestSession()
    expect(await screen.findByText('Searching…')).toBeVisible()
    finish(nothing)
    expect(await screen.findByText(/No Chromecast found yet/)).toBeVisible()
    expect(screen.getByText('From 192.0.2.5. Windows 0, answers 0, open ports 0.')).toBeVisible()
    tell({ type: 'devices', devices: [speaker] })
    expect(await screen.findByRole('button', { name: /Kitchen/ })).toBeVisible()
    await userEvent.keyboard('{Escape}')
    expect(pickerOpen.get()).toBe(false)
  })

  it('lists what a search returns, even if no event comes through', async () => {
    const { engine } = await rig([{ type: 'devices', devices: [] }])
    render(<CastPicker />)
    engine.requestSession()
    expect(await screen.findByRole('button', { name: /Kitchen/ })).toBeVisible()
    await userEvent.keyboard('{Escape}')
  })

  it('controls the device, counts the seconds between its reports, and goes on at the end', async () => {
    const { bridge, engine, events, tell } = await rig()
    tell({ type: 'session', device: speaker })
    await engine.load(src, { autoplay: true })
    vi.useFakeTimers({ now: 0 })
    tell({ type: 'media', playerState: 'PLAYING', idleReason: null, currentTime: 10 })
    vi.useRealTimers()
    await vi.waitFor(() => expect(engine.position).toBeGreaterThan(10), { timeout: 2500 })
    engine.pause()
    expect(bridge.control).toHaveBeenLastCalledWith({ do: 'pause' })
    tell({ type: 'media', playerState: 'PAUSED', idleReason: null, currentTime: 12 })
    expect(events.at(-1)).toEqual({ type: 'status', status: 'paused' })
    engine.seek(60)
    expect(bridge.control).toHaveBeenLastCalledWith({ do: 'seek', to: 60 })
    engine.setVolume(0.3)
    expect(bridge.control).toHaveBeenLastCalledWith({ do: 'volume', to: 0.3 })
    engine.setMuted(true)
    expect(bridge.control).toHaveBeenLastCalledWith({ do: 'mute', to: true })
    tell({ type: 'media', playerState: 'IDLE', idleReason: 'FINISHED', currentTime: 0 })
    expect(events.at(-1)).toEqual({ type: 'ended' })
  })

  it('says when a device cannot be reached or refuses a track, and when none is left', async () => {
    const { bridge, engine, events, tell } = await rig()
    bridge.load.mockRejectedValue('LOAD_FAILED')
    tell({ type: 'session', device: speaker })
    await engine.load(src, { autoplay: true })
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    engine.requestSession() // while connected: stop casting
    expect(bridge.end).toHaveBeenCalled()
    tell({ type: 'devices', devices: [] })
    expect(cast.get().state).toBe('no-devices')
  })

  it('plays a live station and stops it', async () => {
    const { bridge, engine, tell } = await rig()
    tell({ type: 'session', device: speaker })
    const live = {
      url: 'https://radio.test/a',
      contentType: 'audio/mpeg',
      title: 'Station',
      subtitle: null,
      image: null,
    }
    await expect(engine.loadLive(live)).resolves.toBe(true)
    expect(bridge.load.mock.calls[0][0]).toMatchObject({
      contentId: live.url,
      streamType: 'LIVE',
      duration: null,
    })
    engine.stopLive()
    expect(bridge.control).toHaveBeenLastCalledWith({ do: 'stop' })
  })

  it('still knows the session after the page was loaded again', async () => {
    await rig([
      { type: 'devices', devices: [speaker] },
      { type: 'session', device: speaker },
    ])
    expect(cast.get()).toMatchObject({ state: 'connected', device: 'Kitchen' })
  })
})
