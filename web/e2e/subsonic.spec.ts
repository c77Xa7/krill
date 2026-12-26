import { axe, expect, test } from './fixtures'

// M8: create a Subsonic app password in Settings, sign in with it over /rest, revoke it.
test('create, use and revoke a Subsonic app password', async ({ signedIn: page, request }) => {
  await page.goto('/settings#subsonic')
  const section = page.getByRole('dialog', { name: 'Apps and Services' })
  await section.getByLabel('Device or app name').fill('E2E phone')
  await section.getByRole('button', { name: 'Create' }).click()

  const shown = page.getByRole('region', { name: 'New app password for E2E phone' })
  await expect(shown).toBeVisible()
  const value = (label: string) => shown.locator(`dt:text-is("${label}") + dd`).innerText()
  const [server, username, secret] = [
    await value('Server address'),
    await value('Username'),
    await value('App password'),
  ]
  expect(server).toMatch(/^https?:\/\//)
  expect(secret.length).toBeGreaterThan(8)
  expect(await axe(page)).toEqual([])

  const ping = async () =>
    (
      await (
        await request.get('/rest/ping', {
          params: { u: username, p: secret, c: 'e2e', v: '1.16.1', f: 'json' },
        })
      ).json()
    )['subsonic-response'].status as string
  expect(await ping()).toBe('ok')

  await shown.getByRole('button', { name: 'Done' }).click()
  await expect(shown).toBeHidden()
  const row = section.getByRole('listitem').filter({ hasText: 'E2E phone' })
  await expect(row).toContainText('App password')
  await expect(row).toContainText('last used')

  await row.getByRole('button', { name: 'Revoke E2E phone' }).click()
  const confirm = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: 'Revoke', exact: true }) })
  await confirm.getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(section.getByText('E2E phone')).toHaveCount(0)
  expect(await ping()).toBe('failed')
})
