import { expect, test } from './fixtures'

// T13.1 and T13.6: the e2e server has no backup folder, so a backup fails at once. The failure
// shows in Settings and with its error on the Jobs page.
test('a failed job and its error are visible on the Jobs page', async ({ signedIn: page }) => {
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Backups and Logs' }).click()
  const section = page.getByRole('dialog', { name: 'Backups and Logs' })
  await expect(section.getByRole('alert')).toContainText('No backup folder is mounted')
  await section.getByRole('button', { name: 'Back up now' }).click()
  await expect(section.getByTestId('backup-last')).toContainText('does not exist', { timeout: 15_000 })

  await section.getByRole('link', { name: 'Jobs' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Jobs')
  await page.getByRole('radio', { name: 'With errors' }).click()
  const job = page
    .getByRole('list', { name: 'Jobs' })
    .getByRole('listitem')
    .filter({ hasText: 'backup' })
    .first()
  await expect(job).toContainText('failed')
  await expect(job).toContainText('The backup folder')
  await expect(page.getByRole('region', { name: 'Storage' })).toContainText('Database')
})
