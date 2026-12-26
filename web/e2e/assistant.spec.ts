import { axe, chooseModel, expect, test } from './fixtures'

// M7: the assistant against the scripted mock OpenRouter (scripts/mock_openrouter.py).
// The key is a throwaway test value the mock accepts; no real AI service is called.
const TEST_KEY = 'sk-or-e2e-0123456789abcdef'

test('set up the assistant, ask questions, review and approve a proposal', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/settings#assistant')
  await page.getByLabel('OpenRouter API key').fill(TEST_KEY)
  await page
    .getByRole('dialog', { name: 'Apps and Services' })
    .getByRole('region', { name: 'Assistant' })
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await expect(page.getByText(`ending in ${TEST_KEY.slice(-4)}`)).toBeVisible()
  // The key itself is never sent back.
  const settings = await (await request.get('/api/assistant/settings', { headers: auth })).json()
  expect(JSON.stringify(settings)).not.toContain(TEST_KEY)
  await chooseModel(page, 'Mock model')

  await page.goto('/albums')
  await page.getByRole('tab', { name: /Assistant/ }).click()
  const log = page.getByRole('log', { name: 'Assistant conversation' })
  const input = page.getByLabel('Message the assistant')
  await input.fill('Which albums are missing a year?')
  await input.press('Enter')
  await expect(log).toContainText('albums have no year')
  await expect(log).toContainText(/Listed albums: \d+ found/)
  expect(await axe(page)).toEqual([])

  await page.getByRole('button', { name: 'New conversation', exact: true }).click()
  await input.fill('Standardise these genres')
  await input.press('Enter')
  const card = page.getByRole('article', { name: /^Proposal: Genre/ })
  await expect(card).toBeVisible()
  await expect(log).toContainText('Review it and approve')
  await expect(page.getByRole('tab', { name: /Assistant/ })).toContainText('1')
  expect(await axe(page)).toEqual([])

  // Nothing has changed yet.
  const genres = async () =>
    (
      await (
        await request.post('/api/tracks/query', {
          headers: auth,
          data: {
            limit: 500,
            with_total: false,
            filter: { rules: [{ field: 'genre', op: 'eq', value: 'rock' }] },
          },
        })
      ).json()
    ).items.map((t: { genre: string }) => t.genre)
  expect(await genres()).toContain('rock')

  await card.getByRole('button', { name: 'Review' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // Read-only mode (the default) blocks the approval, like any other write.
  await card.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByText(/read-only mode/).first()).toBeVisible()
  await expect(card).toBeVisible()
  const lib = await (await request.get('/api/library/settings', { headers: auth })).json()
  await request.put('/api/library/settings', { headers: auth, data: { ...lib, read_only: false } })

  await card.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByText(/changes? applied/i).first()).toBeVisible({ timeout: 20_000 })
  await expect(card).toBeHidden()
  await expect.poll(genres).not.toContain('rock')
  await page.screenshot({ path: 'test-results/screens/assistant.png' })
})

// A 1×1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

test('pictures can be added or pasted, and chats renamed and pinned', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await request.patch('/api/assistant/settings', { headers: auth, data: { model: 'mock/krill-e2e' } })
  await page.goto('/albums')
  await page.getByRole('tab', { name: /Assistant/ }).click()
  const log = page.getByRole('log', { name: 'Assistant conversation' })
  const input = page.getByLabel('Message the assistant')
  await page
    .getByLabel('Pictures', { exact: true })
    .setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') })
  const row = page.getByRole('list', { name: 'Pictures to send' })
  await expect(row.getByRole('img')).toHaveCount(1)
  await input.evaluate((el, png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'b.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, PNG)
  await expect(row.getByRole('img')).toHaveCount(2)
  expect(await axe(page)).toEqual([])

  // A model that takes none: a warning, and nothing is sent.
  await page.getByRole('button', { name: /^Model: / }).click()
  const models = page.getByRole('list', { name: 'Models' })
  await expect(models.getByRole('button', { name: /^Mock model/ })).toContainText('Sees pictures')
  await models.getByRole('button', { name: /^Mock free model/ }).click()
  await expect(page.getByRole('alert')).toContainText('Mock free model cannot see pictures')
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  await page.getByRole('button', { name: /^Model: / }).click()
  await models.getByRole('button', { name: /^Mock model/ }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  const long = 'What is on these two pictures that I have just added to this chat, and '.repeat(4)
  await input.fill(long)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(log).toContainText('I can see 2 pictures.')
  await expect(log.getByRole('img', { name: 'Sent picture' })).toHaveCount(2)
  await expect(row).toHaveCount(0)

  // Its long name takes two lines at most, on the button and in the list.
  const chats = page.getByRole('button', { name: /^Chats: / })
  await expect(chats).toContainText('What is on these')
  const lines = (el: Element) =>
    Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))
  expect(await chats.locator('.line-clamp-2').evaluate(lines)).toBe(2)
  await chats.click()
  const mine = page.getByRole('button', { name: /^What is on these/ })
  expect(await mine.locator('.line-clamp-2').evaluate(lines)).toBe(2)
  await page.getByRole('button', { name: /^Rename “What is on these/ }).click()
  await page.getByLabel('Chat name').fill('Two pictures')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Pin “Two pictures”' }).click()
  await expect(page.getByRole('region', { name: 'Pinned' }).getByText('Two pictures')).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: 'test-results/screens/assistant-chats.png' })
  expect(await axe(page)).toEqual([])

  // Opened again later, its pictures come from the server.
  await page.keyboard.press('Escape')
  await page.reload()
  await page.getByRole('tab', { name: /Assistant/ }).click()
  await page.getByRole('button', { name: /^Chats: / }).click()
  await page.getByRole('button', { name: 'Two pictures', exact: true }).click()
  await expect(log.getByRole('img', { name: 'Sent picture' })).toHaveCount(2)
  await page.getByRole('button', { name: /^Chats: / }).click()
  await page.getByRole('button', { name: 'Delete “Two pictures”' }).click()
  await expect(page.getByRole('button', { name: 'Two pictures', exact: true })).toHaveCount(0)
})

test('assistant page has no axe violations', async ({ signedIn: page }) => {
  await page.goto('/assistant')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assistant')
  expect(await axe(page)).toEqual([])
})

test('the panel picks the model, tagged free or paid with its prices', async ({
  signedIn: page,
  request,
  token,
}) => {
  const auth = { Authorization: `Bearer ${token}` }
  await page.goto('/albums')
  await page.getByRole('tab', { name: /Assistant/ }).click()
  await page.getByRole('button', { name: /^Model: Mock model/ }).click()
  const list = page.getByRole('list', { name: 'Models' })
  await expect(list.getByRole('button', { name: /^Mock model/ })).toContainText('Paid')
  await expect(list.getByRole('button', { name: /^Mock model/ })).toContainText('In $1 · Out $2 per M tokens')
  await page.getByLabel('Search models').fill('free')
  await expect(list.getByRole('button')).toHaveCount(1)
  await expect(list.getByRole('button', { name: /^Mock free model/ })).toContainText('Free')
  expect(await axe(page)).toEqual([])
  await list.getByRole('button', { name: /^Mock free model/ }).click()
  await expect(page.getByRole('button', { name: /^Model: Mock free model/ })).toBeVisible()
  // The same setting Settings uses.
  const saved = async () =>
    (await (await request.get('/api/assistant/settings', { headers: auth })).json()).model as string
  await expect.poll(saved).toBe('mock/krill-free')
  await request.patch('/api/assistant/settings', { headers: auth, data: { model: 'mock/krill-e2e' } })
})
