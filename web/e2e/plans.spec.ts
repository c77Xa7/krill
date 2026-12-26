import { axe, expect, test } from './fixtures'

// A tag edit is built as a plan and applied straight from its dialog (decision 129), then undone.
test('edit album tags, then undo it from the toast', async ({ signedIn: page, request, token }) => {
  const auth = { Authorization: `Bearer ${token}` }
  const settings = await (await request.get('/api/library/settings', { headers: auth })).json()
  const put = await request.put('/api/library/settings', {
    headers: auth,
    data: { ...settings, read_only: false },
  })
  expect(put.ok()).toBeTruthy()
  const albums = await (await request.get('/api/albums?sort=title&limit=100', { headers: auth })).json()
  const album = albums.items.find((a: { title: string }) => a.title.startsWith('Questions'))
  expect(album).toBeTruthy()

  await page.goto(`/albums/${album.id}`)
  await page.getByRole('button', { name: 'More album actions' }).click()
  await page.getByRole('menuitem', { name: 'Edit tags' }).click()
  await page.getByRole('menuitem', { name: 'Edit album…' }).click()
  const form = page.getByRole('dialog', { name: 'Edit Album' })
  await form.getByRole('combobox', { name: 'Genre' }).fill('E2E Genre')
  // Tags only here: moving the files is covered by the server tests.
  await form.getByRole('checkbox', { name: /Reorganise the folder path/ }).uncheck()
  // No review step: Apply writes the changes, and a toast in the corner shows progress and Undo.
  await form.getByRole('button', { name: 'Apply' }).click()
  await expect(form).toBeHidden()
  const done = page.getByText(/7 changes applied/)
  await expect(done).toBeVisible({ timeout: 20_000 })
  expect(await axe(page)).toEqual([])

  const detail = async () =>
    (await (await request.get(`/api/albums/${album.id}`, { headers: auth })).json()).tracks
  const genres = (await detail()).map((t: { genre: string }) => t.genre)
  expect(genres.filter((g: string) => g === 'E2E Genre')).toHaveLength(7)

  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect
    .poll(async () => (await detail()).filter((t: { genre: string }) => t.genre === 'E2E Genre').length, {
      timeout: 20_000,
    })
    .toBe(0)
})

// Several albums or tracks: Ctrl/Cmd-click selects them, and the selection bar converts or deletes
// them through reviewed plans; Approve applies in the background with the toast, whose Undo
// reverses them.
test('select albums to convert, select tracks to delete, and undo both', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  const settings = await (await request.get('/api/library/settings', { headers: auth })).json()
  await request.put('/api/library/settings', { headers: auth, data: { ...settings, read_only: false } })
  const albums = await (await request.get('/api/albums?sort=title&limit=100', { headers: auth })).json()
  const signal = albums.items.find((a: { title: string }) => a.title === 'Signal Path')
  expect(signal).toBeTruthy()
  const detail = async () =>
    (await (await request.get(`/api/albums/${signal.id}`, { headers: auth })).json()).tracks as {
      file_name: string
    }[]
  const count = (await detail()).length

  await page.goto('/albums')
  await page.getByRole('link', { name: /Signal Path/ }).click({ modifiers: ['ControlOrMeta'] })
  await page.getByRole('link', { name: /Night Shift/ }).click({ modifiers: ['ControlOrMeta'] })
  await expect(page).toHaveURL(/\/albums$/)
  const bar = page.getByRole('toolbar', { name: 'Selection' })
  await expect(bar.getByText('2 albums selected')).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: 'test-results/screens/album-selection.png' })

  await bar.getByRole('button', { name: 'Convert…' }).click()
  const form = page.getByRole('dialog', { name: 'Convert Files' })
  await expect(form.getByLabel('Quality')).toHaveValue('320')
  expect(await axe(page)).toEqual([])
  await form.getByRole('button', { name: 'Review conversion' }).click()
  const review = page.getByRole('dialog', {
    name: /Convert \d+ files? to MP3 320 kbps \(left out: 5 already MP3\)/,
  })
  await review.getByRole('button', { name: /^Approve/ }).click()
  await expect(review).toBeHidden()
  await expect(page.getByText(/changes? applied/)).toBeVisible({ timeout: 60_000 })
  await expect
    .poll(async () => (await detail()).filter((t) => t.file_name.endsWith('.mp3')).length)
    .toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect
    .poll(async () => (await detail()).filter((t) => t.file_name.endsWith('.mp3')).length, {
      timeout: 20_000,
    })
    .toBe(0)

  await page.goto(`/albums/${signal.id}`)
  // Row 0 is the header. Ctrl-click the first track, Shift-click the second: two selected.
  await page
    .getByRole('row')
    .nth(1)
    .click({ modifiers: ['ControlOrMeta'] })
  await page
    .getByRole('row')
    .nth(2)
    .click({ modifiers: ['Shift'] })
  await expect(page).toHaveURL(new RegExp(`/albums/${signal.id}$`))
  const tracksBar = page.getByRole('toolbar', { name: 'Selection' })
  await expect(tracksBar.getByText('2 tracks selected')).toBeVisible()
  await tracksBar.getByRole('button', { name: 'Delete…' }).click()
  await page
    .getByRole('dialog', { name: 'Delete Files' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()
  await expect(page.getByText(/2 changes applied/)).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => (await detail()).length).toBe(count - 2)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await detail()).length, { timeout: 20_000 }).toBe(count)
})
