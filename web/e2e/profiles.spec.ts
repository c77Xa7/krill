import { axe, expect, openSection, test } from './fixtures'

const SHOT = 'test-results/screens'

/** Profiles and ways to sign in (decision 191). Every profile here is made and removed by the test:
 * changing the owner's own sign-in would sign the other tests out. */
test('a profile with a PIN and biometrics, and one without a sign-in', async ({
  signedIn: page,
  baseURL,
  request,
  token,
}) => {
  const headers = { Authorization: `Bearer ${token}` }
  // WebAuthn needs a name, and the tests run at an address.
  const home = (baseURL ?? '').replace('127.0.0.1', 'localhost')
  await page.addInitScript((url) => {
    localStorage.setItem('krill.serverUrl', JSON.stringify(url))
  }, home)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })

  await page.goto(`${home}/settings#pictures`)
  const library = page.getByRole('dialog', { name: 'Library' })
  await expect(library.getByRole('button', { name: 'Find album artwork' })).toBeVisible()
  await library.getByRole('heading', { name: 'Pictures' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${SHOT}/settings-pictures.png` })
  await page.goto(`${home}/settings#profiles`)
  await page.reload()
  const group = page.getByRole('dialog', { name: 'Profiles and Sign-In' })
  await expect(group.getByRole('list', { name: 'Profiles' })).toContainText('owner')
  await openSection(page, 'Your Sign-In')
  await expect(group.getByText('Username and password').first()).toBeVisible()

  // The owner's own name: shown here, never saved, as the other tests sign in with it.
  await group.getByRole('button', { name: 'Change username' }).click()
  const rename = page.getByRole('dialog', { name: 'Change Username' })
  await rename.getByLabel('Username').fill('not a name')
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(rename.getByRole('alert')).toContainText('Use letters, numbers')
  await page.screenshot({ path: `${SHOT}/profile-rename.png` })
  expect(await axe(page)).toEqual([])
  await rename.getByRole('button', { name: 'Cancel' }).click()

  await group.getByRole('button', { name: 'Add profile' }).click()
  const add = page.getByRole('dialog', { name: 'Add Profile' })
  await add.getByLabel('Username').fill('e2e-kid')
  await add.getByRole('radio', { name: 'PIN' }).click()
  await add.getByLabel('New PIN').fill('04a20')
  await add.getByLabel('Repeat PIN').fill('0421')
  await add.getByRole('button', { name: 'Add profile' }).click()
  await expect(add.getByRole('alert')).toHaveText('The PINs don’t match.')
  await add.getByLabel('Repeat PIN').fill('0420')
  await add.getByRole('checkbox', { name: /Also use biometrics/ }).check()
  await expect(add.getByLabel('Permissions')).toHaveValue('read')
  await page.screenshot({ path: `${SHOT}/profile-add.png` })
  expect(await axe(page)).toEqual([])
  await add.getByRole('button', { name: 'Add profile' }).click()
  await expect(add).toBeHidden()
  const kid = group.getByRole('listitem').filter({ hasText: 'e2e-kid' })
  await expect(kid).toContainText('Username and PIN, biometrics')

  await group.getByRole('button', { name: 'Add profile' }).click()
  await add.getByLabel('Username').fill('e2e-guest')
  await add.getByRole('radio', { name: 'No sign-in' }).click()
  await expect(add.getByRole('note')).toContainText('everyone on the internet')
  await add.getByRole('button', { name: 'Add profile' }).click()
  await expect(add.getByRole('alert')).toContainText('Tick the box')
  await add.getByRole('checkbox', { name: 'I understand the risk' }).check()
  await page.screenshot({ path: `${SHOT}/profile-open.png` })
  expect(await axe(page)).toEqual([])
  await add.getByRole('button', { name: 'Add profile' }).click()
  await expect(add).toBeHidden()
  await page.screenshot({ path: `${SHOT}/profiles.png` })

  try {
    // Not signed out first: that would end the token the other tests share.
    await page.goto(`${home}/login`)
    await expect(page.getByRole('button', { name: 'Continue as e2e-guest' })).toBeVisible()
    await page.screenshot({ path: `${SHOT}/login-profiles.png` })
    expect(await axe(page)).toEqual([])
    await page.getByRole('button', { name: 'e2e-kid with biometrics' }).click()
    await expect(page).toHaveURL(/albums/)

    // This profile plays the library; what changes files or the server is not offered.
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    const menu = page.getByRole('dialog')
    await expect(menu.getByText('e2e-kid')).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Downloads' })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Health' })).toBeHidden()
    await expect(menu.getByRole('button', { name: 'Rescan' })).toBeHidden()
    await expect(menu.getByRole('button', { name: /Trash/ })).toBeHidden()
    await menu.getByRole('button', { name: 'Sign out' }).click()

    await page.getByLabel('Username').fill('e2e-kid')
    await page.getByLabel('Password or PIN').fill('9999')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('alert')).toHaveText('Incorrect username, password or PIN.')
    // Once the owner lets it edit, so are the tools for that, but not deleting or the server.
    const list = (await (await request.get('/api/profiles', { headers })).json()) as {
      id: number
      username: string
    }[]
    const id = list.find((p) => p.username === 'e2e-kid')?.id
    await request.patch(`/api/profiles/${id}`, { headers, data: { access: 'edit' } })
    await page.getByLabel('Password or PIN').fill('0420')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL(/albums/)

    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await expect(menu.getByRole('link', { name: 'Health' })).toBeVisible()
    await expect(menu.getByRole('button', { name: 'Rescan' })).toBeVisible()
    await expect(menu.getByRole('button', { name: /Trash/ })).toBeHidden()
    await page.screenshot({ path: `${SHOT}/menu-editor.png` })
    // Within the app: a page load would bring the owner's token back.
    await menu.getByRole('link', { name: 'Settings' }).click()
    await expect(page.getByRole('link', { name: /^History/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Backups and Logs/ })).toBeHidden()
    await page.screenshot({ path: `${SHOT}/settings-editor.png` })

    // Anyone can delete their own profile.
    await page.getByRole('button', { name: /^Profiles and Sign-In/ }).click()
    await group.getByRole('button', { name: 'Delete my profile' }).click()
    const gone = page.getByRole('dialog', { name: 'Delete My Profile' })
    await gone.getByLabel('Current PIN').fill('9999')
    await gone.getByRole('button', { name: 'Delete my profile' }).click()
    await expect(gone.getByRole('alert')).toContainText('not your current password or PIN')
    await page.screenshot({ path: `${SHOT}/profile-delete.png` })
    expect(await axe(page)).toEqual([])
    await gone.getByLabel('Current PIN').fill('0420')
    await gone.getByRole('button', { name: 'Delete my profile' }).click()
    await expect(page).toHaveURL(/login/)
    await page.getByLabel('Username').fill('e2e-kid')
    await page.getByLabel('Password or PIN').fill('0420')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('alert')).toHaveText('Incorrect username, password or PIN.')
  } finally {
    const all = (await (await request.get('/api/profiles', { headers })).json()) as {
      id: number
      username: string
    }[]
    for (const p of all.filter((x) => x.username.startsWith('e2e-')))
      await request.delete(`/api/profiles/${p.id}`, { headers })
  }
})
