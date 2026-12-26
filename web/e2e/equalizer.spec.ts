import { axe, expect, test } from './fixtures'

// M14: the equalizer overlay on the context panel (desktop) and the sheet on phones (T14.4).
// Saved presets go to the user's server settings; the curve and active preset stay on the device.
test('equalizer overlay: presets, sliders, saved presets', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const albums = await (await request.get('/api/albums?limit=50', { headers: auth })).json()
  await page.goto(`/albums/${albums.items[0].id}`)
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Play “/ })
    .click()
  const bar = page.getByRole('contentinfo', { name: 'Player' })
  await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible()

  await bar.getByRole('button', { name: 'Equalizer' }).click()
  const eq = page.getByRole('region', { name: 'Equalizer' })
  await expect(eq).toBeVisible()
  const on = eq.getByRole('button', { name: 'Equalizer on' })
  await expect(on).toHaveAttribute('aria-pressed', 'false')

  // A preset sets every band and turns the equalizer on.
  await eq.getByLabel('Preset', { exact: true }).selectOption('Rock')
  await expect(on).toHaveAttribute('aria-pressed', 'true')
  await expect(eq.getByRole('slider', { name: '31 Hz' })).toHaveValue('5')
  await expect(eq.getByRole('slider', { name: '1 kHz' })).toHaveValue('-1')
  await expect(eq.getByText(/Preamp lowered to -\d/)).toBeVisible()

  // Moving a band with the keyboard makes it a custom curve.
  await eq.getByRole('slider', { name: '1 kHz' }).focus()
  await page.keyboard.press('ArrowUp')
  await expect(eq.getByRole('slider', { name: '1 kHz' })).toHaveValue('0')
  await expect(eq.getByLabel('Preset', { exact: true })).toHaveValue('')
  expect(await axe(page)).toEqual([])

  // Audio keeps playing through the filters.
  const seek = bar.getByRole('slider', { name: 'Seek' })
  const t0 = Number(await seek.inputValue())
  await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(t0)

  // Save it: a built-in name is refused, a new one is stored on the server.
  await eq.getByRole('button', { name: 'Save as preset' }).click()
  await eq.getByLabel('Preset name').fill('rock')
  await eq.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(eq.getByText('That is the name of a built-in preset.')).toBeVisible()
  await eq.getByLabel('Preset name').fill('Car')
  await eq.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(eq.getByLabel('Preset', { exact: true })).toHaveValue('Car')
  const settings = await (await request.get('/api/me/settings', { headers: auth })).json()
  expect(settings['ui.eq_presets']).toEqual([
    { name: 'Car', preamp: 0, gains: [5, 4, 3, 1, -1, 0, 1, 3, 4, 5] },
  ])
  await page.screenshot({ path: 'test-results/screens/equalizer.png' })

  // The device keeps its curve and active preset across a reload.
  await page.reload()
  await page.getByRole('contentinfo', { name: 'Player' }).getByRole('button', { name: 'Equalizer' }).click()
  await expect(eq.getByLabel('Preset', { exact: true })).toHaveValue('Car')
  await expect(eq.getByRole('button', { name: 'Equalizer on' })).toHaveAttribute('aria-pressed', 'true')

  // Delete the preset again; the curve stays as custom.
  await eq.getByRole('button', { name: 'Delete preset' }).click()
  await expect(eq.getByLabel('Preset', { exact: true })).toHaveValue('')
  await expect
    .poll(
      async () => (await (await request.get('/api/me/settings', { headers: auth })).json())['ui.eq_presets'],
    )
    .toEqual([])
  await eq.getByRole('button', { name: 'Equalizer on' }).click()
  await eq.getByRole('button', { name: 'Close equalizer' }).click()
  await expect(eq).toBeHidden()
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('equalizer sheet on now playing', async ({ signedIn: page }) => {
    await page.goto('/now-playing')
    await page.getByRole('button', { name: 'Equalizer' }).click()
    const sheet = page.getByRole('dialog', { name: 'Equalizer' })
    await expect(sheet).toBeVisible()
    await sheet.getByLabel('Preset', { exact: true }).selectOption('Bass Boost')
    await expect(sheet.getByRole('slider', { name: '31 Hz' })).toHaveValue('7')
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: 'test-results/screens/equalizer-phone.png' })
    await sheet.getByRole('button', { name: 'Equalizer on' }).click()
  })
})
