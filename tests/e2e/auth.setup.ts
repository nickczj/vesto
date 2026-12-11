import { expect, test as setup } from '@playwright/test'
import { AUTH_PASSWORD, AUTH_USER, OWNER_STORAGE_STATE } from './support/auth'

/**
 * Sign in once with the password form and keep the session cookie, so the
 * other specs start signed in the way a browser would be.
 */
setup('sign in with the password', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)

  await page.getByLabel('Username').fill(AUTH_USER)
  await page.getByLabel('Password').fill(AUTH_PASSWORD)
  await page.getByRole('button', { name: 'Sign in with password' }).click()

  await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
  await page.context().storageState({ path: OWNER_STORAGE_STATE })
})
