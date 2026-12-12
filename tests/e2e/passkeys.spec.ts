import { expect, test, type Page } from '@playwright/test'
import { OWNER_STORAGE_STATE } from './support/auth'

test.use({ storageState: OWNER_STORAGE_STATE })

/**
 * Chrome's virtual authenticator, standing in for 1Password: it keeps
 * discoverable credentials, verifies the user, and answers without a prompt.
 */
async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })

  return {
    async credentials() {
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
      return credentials
    },
  }
}

async function openPasskeys(page: Page) {
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Passkeys' }).click()
  const dialog = page.getByRole('dialog', { name: 'Passkeys' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login\?reason=signed-out$/)
}

test('adds a passkey, signs in with it alone, and removes it', async ({ page }) => {
  const authenticator = await addVirtualAuthenticator(page)
  // The e2e database outlives a run, so name this run's passkey uniquely.
  const name = `E2E passkey ${Date.now()}`

  await page.goto('/')
  let dialog = await openPasskeys(page)

  await dialog.getByLabel(/^Name/).fill(name)
  await dialog.getByRole('button', { name: 'Add a passkey' }).click()

  const row = dialog.getByRole('listitem').filter({ hasText: name })
  await expect(row).toBeVisible()
  await expect(row).toContainText('not used yet')

  const credentials = await authenticator.credentials()
  expect(credentials).toHaveLength(1)
  expect(credentials[0]!.isResidentCredential).toBe(true)
  expect(credentials[0]!.rpId).toBe('localhost')

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await signOut(page)

  // Signed out: the passkey alone gets back in.
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
  await expect(page).toHaveURL(/localhost:\d+\/$/)

  dialog = await openPasskeys(page)
  await expect(row).toContainText('last used')

  page.once('dialog', confirm => void confirm.accept())
  await row.getByRole('button', { name: `Remove ${name}` }).click()
  await expect(row).toHaveCount(0)

  await page.keyboard.press('Escape')
  await signOut(page)

  // The authenticator still holds it, but Vesto no longer accepts it.
  await page.getByRole('button', { name: 'Sign in with passkey' }).click()
  await expect(page.getByRole('alert')).toContainText('This passkey is not registered with Vesto.')
  await expect(page).toHaveURL(/\/login\?reason=signed-out$/)
})

test('refuses to register the same authenticator twice', async ({ page }) => {
  await addVirtualAuthenticator(page)
  const name = `E2E duplicate ${Date.now()}`

  await page.goto('/')
  const dialog = await openPasskeys(page)
  await dialog.getByLabel(/^Name/).fill(name)
  await dialog.getByRole('button', { name: 'Add a passkey' }).click()
  const row = dialog.getByRole('listitem').filter({ hasText: name })
  await expect(row).toBeVisible()

  await dialog.getByRole('button', { name: 'Add a passkey' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('This password manager or device already holds a Vesto passkey.')

  page.once('dialog', confirm => void confirm.accept())
  await row.getByRole('button', { name: `Remove ${name}` }).click()
  await expect(row).toHaveCount(0)
})
