import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'

import { KrillPlayer, type BitPerfect } from '@/lib/platform'

import { BitPerfectSetting } from './bit-perfect'

vi.mock('@/lib/platform', () => ({
  KrillPlayer: {
    getBitPerfect: vi.fn(),
    setBitPerfect: vi.fn(() => Promise.resolve()),
    addListener: vi.fn(),
  },
}))

const base: BitPerfect = { supported: true, enabled: false, device: null, rates: [], playing: null }
let tell: (b: BitPerfect) => void

async function show(b: BitPerfect) {
  vi.mocked(KrillPlayer.getBitPerfect).mockResolvedValue(b)
  vi.mocked(KrillPlayer.addListener).mockImplementation(((_: string, handler: typeof tell) => {
    tell = handler
    return Promise.resolve({ remove: () => Promise.resolve() })
  }) as never)
  render(<BitPerfectSetting />)
  return screen.findByRole('checkbox', { name: /^Bit-perfect USB/ })
}

it('warns about the volume, turns on, and says what the DAC gets', async () => {
  const box = await show(base)
  expect(screen.getByText(/music plays at full level/)).toBeVisible()
  await userEvent.click(box)
  expect(KrillPlayer.setBitPerfect).toHaveBeenCalledWith({ enabled: true })
  act(() => tell({ ...base, enabled: true }))
  expect(screen.getByRole('status')).toHaveTextContent('No USB DAC is connected.')
  const dac = { ...base, enabled: true, device: 'My DAC', rates: [44100, 96000] }
  act(() => tell(dac))
  expect(screen.getByRole('status')).toHaveTextContent('My DAC takes 44.1, 96 kHz.')
  act(() => tell({ ...dac, playing: { rate: 96000, bits: 32 } }))
  expect(screen.getByRole('status')).toHaveTextContent('Playing on My DAC: 96 kHz, 32-bit.')
  act(() => tell({ ...dac, rates: [] }))
  expect(screen.getByRole('status')).toHaveTextContent('doesn’t offer bit-perfect output')
})

it('cannot be turned on before Android 14', async () => {
  expect(await show({ ...base, supported: false })).toBeDisabled()
  expect(screen.getByText('Needs Android 14 or newer.')).toBeVisible()
})
