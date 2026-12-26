import type { APIRequestContext, Locator, Page } from '@playwright/test'

import { axe, expect, test } from './fixtures'

// More info with its spectrogram, and on phones: the artist's page, the narrow number column, a job's
// toast that can be swiped away over an open menu, and the bubble it can be instead.

const SHOTS = 'test-results/screens'

async function boxOf(on: Locator) {
  const box = await on.boundingBox()
  if (!box) throw new Error('not on screen')
  return box
}

test('More info lists what is known about a track and draws its spectrogram', async ({ signedIn: page }) => {
  await page.goto('/tracks')
  const row = page.getByTestId('tracks-scroll').getByRole('row').filter({ hasText: 'Duet in A' })
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'More info' }).click()
  const dialog = page.getByRole('dialog', { name: 'Duet in A' })
  await expect(dialog.getByRole('region', { name: 'File' })).toContainText(/Sample rate/)
  await expect(dialog.getByRole('img', { name: 'Spectrogram of Duet in A' })).toBeVisible()
  await expect(dialog.getByText('22.1 kHz (FLAC)')).toBeVisible()
  await expect(dialog.getByText('20.1 kHz (320 kbps)')).toBeVisible()
  expect(await axe(page)).toEqual([])
  await page.screenshot({ path: `${SHOTS}/more-info.png` })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  const swipe = async (page: Page, from: { x: number; y: number }, dx: number, dy: number) => {
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })
    await touch('touchStart', from)
    for (let i = 1; i <= 8; i++)
      await touch('touchMove', { x: from.x + (dx * i) / 8, y: from.y + (dy * i) / 8 })
    await touch('touchEnd')
  }

  /** Edit an album's genre, with the job reported as running until `finish`. */
  async function startJob(page: Page, request: APIRequestContext, token: string) {
    const headers = { Authorization: `Bearer ${token}` }
    const settings = await (await request.get('/api/library/settings', { headers })).json()
    await request.put('/api/library/settings', { headers, data: { ...settings, read_only: false } })
    const job = { done: 2, running: true }
    await page.route(/\/api\/jobs\/\d+$/, async (r) => {
      const res = await r.fetch()
      const json = await res.json()
      if (job.running) Object.assign(json, { status: 'running', progress: { done: job.done, total: 7 } })
      await r.fulfill({ response: res, json })
    })
    await page.goto('/albums')
    await page
      .getByRole('list', { name: 'Albums' })
      .getByRole('link')
      .filter({ hasText: 'Signal Path' })
      .first()
      .click()
    await expect(page.getByRole('heading', { name: 'Signal Path', level: 2 })).toBeVisible()
    await page.getByRole('button', { name: 'More album actions' }).click()
    await page.getByRole('menuitem', { name: 'Edit tags' }).click()
    await page.getByRole('menuitem', { name: 'Edit album…' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: 'Genre', exact: true }).fill('Bubble Test')
    await dialog.getByRole('button', { name: /^Apply/ }).click()
    return job
  }

  test('an artist’s name and button sit beside the picture; the number column is narrow', async ({
    signedIn: page,
  }) => {
    await page.goto('/artists')
    await page.getByRole('list', { name: 'Artists' }).getByRole('link').first().click()
    const picture = page.locator('[data-page]:not([hidden]) [data-hero]')
    const button = page.getByRole('button', { name: 'More artist actions' })
    await expect(button).toBeVisible()
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${SHOTS}/artist.png` })
    const p = await boxOf(picture)
    const b = await boxOf(button)
    expect(b.x).toBeGreaterThan(p.x + p.width)
    expect(b.y).toBeLessThan(p.y + p.height)

    await page.goto('/albums')
    await page.getByRole('list', { name: 'Albums' }).getByRole('link').first().click()
    const number = page.getByRole('columnheader').first()
    await expect(number).toBeVisible()
    expect((await boxOf(number)).width).toBeLessThanOrEqual(52)
    await page.getByRole('table').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${SHOTS}/album.png`, fullPage: true })
  })

  test('a job’s toast swipes away over an open menu, which stays open', async ({
    signedIn: page,
    request,
    token,
  }) => {
    const job = await startJob(page, request, token)
    const text = page.getByText(/2 done, 5 left/)
    await expect(text).toBeVisible()
    await page.getByRole('button', { name: 'More album actions' }).click()
    const menu = page.getByRole('menuitem', { name: 'Edit tags' })
    await expect(menu).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/toast-over-menu.png` })
    const box = await boxOf(text)
    await swipe(page, { x: box.x + 40, y: box.y + 6 }, 0, 120)
    await expect(text).toHaveCount(0)
    await expect(menu).toBeVisible()
    job.running = false
    await expect(page.getByText(/changes applied/)).toBeVisible({ timeout: 20_000 })
    await expect(menu).toBeVisible()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(page.getByText(/Every file is back/)).toBeVisible({ timeout: 20_000 })
  })

  test('as a bubble a job counts down in the corner and opens along the top', async ({
    signedIn: page,
    request,
    token,
  }) => {
    await page.addInitScript(() => localStorage.setItem('krill.toastStyle', '"bubble"'))
    const job = await startJob(page, request, token)
    const circle = page.getByRole('button', { name: /Show details/ })
    await expect(circle).toContainText('5 left')
    const at = await boxOf(circle)
    expect(at.x).toBeLessThan(20)
    expect(at.y).toBeLessThan(60) // under the plain-HTTP warning
    await page.waitForTimeout(400)
    expect(await axe(page)).toEqual([])
    await page.screenshot({ path: `${SHOTS}/bubble.png` })
    job.done = 5
    await expect(circle).toContainText('2 left')

    // It stays in sight, over the top bar, while the album shrinks back into the grid.
    await page.evaluate(() => {
      const start = document.startViewTransition.bind(document)
      document.startViewTransition = (update) => {
        const run = start(update)
        void run.ready.then(() => {
          const groups = document
            .getAnimations()
            .map((a) => (a.effect as KeyframeEffect).pseudoElement ?? '')
            .filter((p) => p.startsWith('::view-transition'))
          document.documentElement.dataset.moved = groups.join(' ')
        })
        return run
      }
      history.back()
    })
    await expect(page.locator('html')).toHaveAttribute('data-moved', /\(toast-bubble\)/)
    await expect(circle).toBeVisible()
    await page.goForward()

    await circle.click()
    const text = page.getByText(/5 done, 2 left/)
    await expect(text).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/bubble-open.png` })
    const box = await boxOf(text)
    expect(box.y).toBeLessThan(160)
    await swipe(page, { x: box.x + 40, y: box.y + 6 }, 0, -120)
    await expect(circle).toContainText('2 left')

    job.running = false
    await expect(circle).toContainText('done', { timeout: 20_000 })
    await page.waitForTimeout(700)
    await page.screenshot({ path: `${SHOTS}/bubble-done.png` })
    await circle.click()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(circle).toContainText('Undone', { timeout: 20_000 })
  })
})
