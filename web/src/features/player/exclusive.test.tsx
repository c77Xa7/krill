import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { toast } from '@/lib/toast'

import type { Engine, EngineEvent, EngineSource } from './engine'
import { OutputEngine, exclusiveDevice, exclusiveOutput, type ExclusiveBridge } from './exclusive'
import { ExclusiveSetting } from './exclusive-setting'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }))

const src = (key: string): EngineSource => ({
  key,
  trackId: 1,
  url: `https://krill.test/api/stream/${key}`,
  duration: 200,
  gain: 0.5,
  meta: { title: key, artist: 'Artist', album: null, artTrackId: null, badge: null },
})
const sent = (key: string) => ({ key, url: `https://krill.test/api/stream/${key}`, gain: 0.5 })

function rig() {
  let web: (e: EngineEvent) => void = () => undefined
  let native: Parameters<ExclusiveBridge['listen']>[0] = () => undefined
  const shared = {
    position: 42,
    load: vi.fn(async () => undefined),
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
      web = h
      return () => undefined
    },
  } satisfies Engine
  const bridge = {
    listen: (h) => void (native = h),
    load: vi.fn(),
    next: vi.fn(),
    control: vi.fn(),
    song: vi.fn(),
  } satisfies ExclusiveBridge
  const engine = new OutputEngine(shared, bridge)
  const events: EngineEvent[] = []
  engine.listen((e) => events.push(e))
  return {
    engine,
    shared,
    bridge,
    events,
    web: (e: EngineEvent) => web(e),
    native: (e: Parameters<typeof native>[0]) => native(e),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  exclusiveDevice.set(null)
  exclusiveOutput.set(null)
})

it('leaves everything to the web engine while it is off', async () => {
  const { engine, shared, bridge, events, web, native } = rig()
  await engine.load(src('a'), { autoplay: true })
  engine.setNext(src('b'))
  expect(shared.load).toHaveBeenCalledWith(src('a'), { autoplay: true })
  expect(shared.setNext).toHaveBeenCalledWith(src('b'))
  expect(bridge.load).not.toHaveBeenCalled()
  native({ type: 'ended' }) // late word from the other player
  web({ type: 'time', position: 3 })
  expect(events).toEqual([{ type: 'time', position: 3 }])
  expect(engine.position).toBe(42)
})

it('plays through the app while it is on, next track and media keys included', async () => {
  exclusiveDevice.set('dac')
  const { engine, shared, bridge, events, native } = rig()
  engine.setVolume(0.5)
  await engine.load(src('a'), { autoplay: true, startAt: 7 })
  engine.setNext(src('b'))
  expect(shared.load).not.toHaveBeenCalled()
  expect(shared.stop).toHaveBeenCalled()
  expect(bridge.load).toHaveBeenCalledWith({ source: sent('a'), device: 'dac', start: 7, play: true })
  expect(bridge.control).toHaveBeenCalledWith({ do: 'volume', to: 0.25 })
  expect(bridge.next).toHaveBeenLastCalledWith(sent('b'))
  native({ type: 'output', device: 'DAC', rate: 96000, bits: 24, exact: true })
  native({ type: 'status', status: 'playing' })
  native({ type: 'time', position: 9 })
  expect(exclusiveOutput.get()).toMatchObject({ device: 'DAC', rate: 96000 })
  expect(engine.position).toBe(9)
  native({ type: 'advanced', key: 'b' })
  expect(engine.position).toBe(0)
  expect(bridge.song).toHaveBeenLastCalledWith({ title: 'b', artist: 'Artist', album: null })
  native({ type: 'key', action: 'pause' })
  expect(bridge.control).toHaveBeenLastCalledWith({ do: 'pause' })
  native({ type: 'key', action: 'next' })
  expect(events.slice(-2)).toEqual([
    { type: 'advanced', key: 'b' },
    { type: 'remote', action: 'next' },
  ])
})

it('plays what the device refuses the normal way, says so once, and tries again with the next track', async () => {
  exclusiveDevice.set('')
  const { engine, shared, bridge, events, web, native } = rig()
  const refuse = (key: string) => native({ type: 'refused', key, reason: 'It doesn’t take 22 kHz.' })
  await engine.load(src('a'), { autoplay: true })
  expect(bridge.load).toHaveBeenLastCalledWith(expect.objectContaining({ device: null }))
  refuse('old') // not this track
  expect(shared.load).not.toHaveBeenCalled()
  refuse('a')
  expect(shared.load).toHaveBeenCalledWith(src('a'), { autoplay: true, startAt: 0 })
  engine.setNext(src('b'))
  expect(shared.setNext).not.toHaveBeenCalledWith(src('b')) // or it would never try again
  web({ type: 'ended' })
  expect(events.at(-1)).toEqual({ type: 'ended' })
  await engine.load(src('b'), { autoplay: true })
  expect(bridge.load).toHaveBeenCalledTimes(2)
  refuse('b')
  expect(toast.error).toHaveBeenCalledTimes(1)
})

it('moves the track that plays when the setting changes', async () => {
  const { engine, shared, bridge, web, native } = rig()
  await engine.load(src('a'), { autoplay: true })
  engine.setNext(src('b'))
  web({ type: 'status', status: 'playing' })
  exclusiveDevice.set('')
  expect(bridge.load).toHaveBeenCalledWith({ source: sent('a'), device: null, start: 42, play: true })
  expect(bridge.next).toHaveBeenLastCalledWith(sent('b'))
  native({ type: 'status', status: 'paused' })
  native({ type: 'time', position: 50 })
  exclusiveDevice.set(null)
  expect(bridge.control).toHaveBeenCalledWith({ do: 'stop' })
  expect(shared.load).toHaveBeenLastCalledWith(src('a'), { autoplay: false, startAt: 50 })
})

it('offers the outputs and says what the device gets', async () => {
  invoke.mockResolvedValue([{ id: 'x1', name: 'My DAC' }])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ExclusiveSetting />
    </QueryClientProvider>,
  )
  expect(screen.queryByLabelText('Output')).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: /^Exclusive output/ }))
  await screen.findByRole('option', { name: 'My DAC' })
  await userEvent.selectOptions(screen.getByLabelText('Output'), 'My DAC')
  expect(exclusiveDevice.get()).toBe('x1')
  act(() => exclusiveOutput.set({ device: 'My DAC', rate: 44100, bits: 16, exact: false }))
  expect(screen.getByRole('status')).toHaveTextContent(
    'Playing on My DAC: 44.1 kHz, 16-bit, fewer than the track has.',
  )
  await userEvent.click(screen.getByRole('checkbox', { name: /^Exclusive output/ }))
  expect(exclusiveDevice.get()).toBeNull()
})
