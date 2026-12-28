import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { themeStore, type ThemePrefs } from '@/lib/theme'
import { getUserSettings, putUserSetting } from '@/lib/user-settings'

import { useThemeSync } from './theme-sync'

vi.mock('@/lib/user-settings', () => ({
  getUserSettings: vi.fn(),
  putUserSetting: vi.fn(() => Promise.resolve()),
}))

const theme = (dark: string): ThemePrefs => ({ mode: 'dark', accents: { dark, light: '#FF2E88' } })
let answer: (all: Record<string, unknown>) => void

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getUserSettings).mockReturnValue(new Promise((done) => (answer = done)))
  themeStore.set(theme('#0266FC'))
})

it('takes the theme saved on the server', async () => {
  renderHook(() => useThemeSync())
  answer({ 'ui.theme': theme('#C6FF00') })
  await waitFor(() => expect(themeStore.get()).toEqual(theme('#C6FF00')))
  expect(putUserSetting).not.toHaveBeenCalled()
})

it('keeps and saves a change made before the server answered', async () => {
  renderHook(() => useThemeSync())
  themeStore.set(theme('#FF5F1F'))
  answer({ 'ui.theme': theme('#C6FF00') })
  await waitFor(() => expect(putUserSetting).toHaveBeenCalledWith('ui.theme', theme('#FF5F1F')))
  expect(themeStore.get()).toEqual(theme('#FF5F1F'))
})
