import { axe, expect, test } from './fixtures'

// Tidy values (the menu): the test library spells one album artist "The Band" and "Band, The".
test('tidy values finds spellings of one value, applies them and undoes it', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const settings = await (await request.get('/api/library/settings', { headers: auth })).json()
  await request.put('/api/library/settings', { headers: auth, data: { ...settings, read_only: false } })
  const spellings = async () => {
    const r = await request.post('/api/tracks/values', {
      headers: auth,
      data: { query: {}, field: 'album_artist', search: 'band', limit: 50 },
    })
    return ((await r.json()).values as { value: string }[]).map((v) => v.value)
  }
  await page.goto('/albums')
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('dialog').getByRole('link', { name: 'Tidy Values' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tidy Values')
  await page.getByLabel('Field').selectOption('albumartist')
  await page.getByRole('button', { name: 'Find similar values' }).click()
  const group = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Band, The/ }) })
  await expect(group).toHaveCount(1)
  await expect(group.getByRole('checkbox')).toBeChecked()
  // Keep the less used spelling instead: it fills the box.
  await group.getByRole('button', { name: /^Band, The/ }).click()
  await expect(group.getByRole('textbox')).toHaveValue('Band, The')
  await group.getByRole('button', { name: /^The Band/ }).click()
  expect(await axe(page)).toEqual([])

  // No review step: Apply writes the change, and the toast offers Undo (decision 129).
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page.getByText(/Tidying Album artist: [\d,]+ changes? applied/)).toBeVisible({
    timeout: 20_000,
  })
  await page.screenshot({ path: 'test-results/screens/tidy.png' })
  await expect.poll(spellings).not.toContain('Band, The')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(spellings, { timeout: 20_000 }).toContain('Band, The')
})
