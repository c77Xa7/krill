import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type Page } from '@playwright/test'

export const USERNAME = 'owner'
export const PASSWORD = process.env.E2E_PASSWORD ?? 'e2e-test-password'

type Mode = 'dark' | 'light'

export const test = base.extend<{ signedIn: Page; setMode: (m: Mode) => Promise<void> }, { token: string }>({
  token: [
    async ({ playwright }, use, info) => {
      const api = await playwright.request.newContext({ baseURL: info.project.use.baseURL })
      const res = await api.post('/api/auth/login', { data: { username: USERNAME, password: PASSWORD } })
      expect(res.ok()).toBeTruthy()
      await use((await res.json()).token as string)
      await api.dispose()
    },
    { scope: 'worker' },
  ],
  setMode: async ({ request, token }, use) => {
    await use(async (mode) => {
      const value = { mode, accents: { dark: '#0266FC', light: '#FF2E88' } }
      const res = await request.put('/api/me/settings/ui.theme', {
        data: { value },
        headers: { Authorization: `Bearer ${token}` },
      })
      expect(res.ok()).toBeTruthy()
    })
  },
  signedIn: async ({ page, token, baseURL }, use) => {
    await page.addInitScript(
      ([url, tok]) => {
        localStorage.setItem('krill.serverUrl', JSON.stringify(url))
        localStorage.setItem('krill.token', JSON.stringify(tok))
      },
      [baseURL, token],
    )
    await use(page)
  },
})

/** Serious and critical axe violations, formatted for a readable failure. */
export async function axe(page: Page) {
  // Contrast is only meaningful once dialogs and menus have finished fading in.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity),
  )
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.id}: ${v.help} (${v.nodes
          .map((n) => n.target.join(' '))
          .slice(0, 3)
          .join(', ')})`,
    )
}

export { expect }

/** Opens Filter, Sort, Grid options or Columns from the header's View menu. */
export async function openView(
  page: Page,
  item: 'Filter' | 'Sort' | 'Grid options' | 'List options' | 'Columns',
) {
  await page.getByRole('button', { name: /^View options/ }).click()
  await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click()
}

/** Opens the page's own search from the header's Search button. */
export async function searchPage(page: Page, label: string) {
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('menuitem', { name: label }).click()
}

/** Opens one section of the Settings group that is open: they start closed. */
export async function openSection(page: Page, title: string) {
  await page.getByRole('heading', { name: title, exact: true, level: 2 }).click()
}

/** Choose the assistant's model with the model picker in Settings (#assistant-model). */
export async function chooseModel(page: Page, name: string) {
  await page.locator('#assistant-model').click()
  await page
    .getByRole('list', { name: 'Models' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click()
  await expect(page.locator('#assistant-model')).toContainText(name)
}
