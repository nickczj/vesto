import { expect, test } from '@playwright/test'
import {
  AUTH_PASSWORD,
  AUTH_USER,
  basicAuthHeader,
  OWNER_STORAGE_STATE,
  SIGNED_OUT,
} from './support/auth'

test.describe('signed out', () => {
  test.use({ storageState: SIGNED_OUT })

  test('goes to the sign-in page and back to the same page after the password', async ({ page }) => {
    const consoleErrors: string[] = []
    const failedRequests: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('response', (response) => {
      if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`)
    })

    await page.goto('/?from=e2e')
    await expect(page).toHaveURL(/\/login\?/)
    // The server encodes the return path; Vue Router may re-encode it more
    // loosely once the page loads, so compare the decoded value.
    expect(new URL(page.url()).searchParams.get('redirect')).toBe('/?from=e2e')
    await expect(page.getByRole('heading', { name: /Vesto.*Sign in/ })).toBeVisible()

    // The passkey comes first; the password form is the fallback below it.
    const passkey = page.getByRole('button', { name: 'Sign in with passkey' })
    const username = page.getByLabel('Username')
    const password = page.getByLabel('Password')
    await expect(passkey).toBeEnabled()
    const passkeyBox = await passkey.boundingBox()
    const usernameBox = await username.boundingBox()
    expect(passkeyBox!.y).toBeLessThan(usernameBox!.y)

    await expect(username).toHaveAttribute('autocomplete', 'username')
    await expect(password).toHaveAttribute('autocomplete', 'current-password')

    await username.fill(AUTH_USER)
    await password.fill(AUTH_PASSWORD)
    await page.getByRole('button', { name: 'Sign in with password' }).click()

    await expect(page).toHaveURL(/\/\?from=e2e$/)
    await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
    await page.waitForLoadState('networkidle')

    expect(failedRequests).toEqual([])
    expect(consoleErrors).toEqual([])
  })

  test('says so when the password is wrong and stays on the form', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Username').fill(AUTH_USER)
    await page.getByLabel('Password').fill('not-the-password')
    await page.getByRole('button', { name: 'Sign in with password' }).click()

    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.')
    await expect(page).toHaveURL(/\/login$/)

    // A right password afterwards still works, and resets the failure count.
    await page.getByLabel('Password').fill(AUTH_PASSWORD)
    await page.getByRole('button', { name: 'Sign in with password' }).click()
    await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
  })

  test('issues a sealed, HttpOnly, SameSite=Lax session cookie for 30 days', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Username').fill(AUTH_USER)
    await page.getByLabel('Password').fill(AUTH_PASSWORD)

    const [response] = await Promise.all([
      page.waitForResponse(candidate => candidate.url().endsWith('/api/auth/login')),
      page.getByRole('button', { name: 'Sign in with password' }).click(),
    ])
    expect(response.status()).toBe(200)

    const setCookie = (await response.headersArray())
      .filter(header => header.name.toLowerCase() === 'set-cookie')
      .map(header => header.value)
      .find(value => value.startsWith('nuxt-auth-session='))
    expect(setCookie).toBeDefined()
    expect(setCookie).toMatch(/;\s*Max-Age=2592000/i)
    expect(setCookie).toMatch(/;\s*Path=\//i)
    expect(setCookie).toMatch(/;\s*HttpOnly/i)
    expect(setCookie).toMatch(/;\s*Secure/i)
    expect(setCookie).toMatch(/;\s*SameSite=Lax/i)

    const cookie = (await page.context().cookies()).find(candidate => candidate.name === 'nuxt-auth-session')
    expect(cookie?.httpOnly).toBe(true)
    expect(cookie?.sameSite).toBe('Lax')
    // Sealed: the browser holds ciphertext, not the session's contents.
    expect(cookie?.value).not.toContain(AUTH_USER)
  })

  test('answers the API with a 401 that never asks for Basic credentials', async ({ request }) => {
    const anonymous = await request.get('/api/assets')
    expect(anonymous.status()).toBe(401)
    expect(anonymous.headers()['www-authenticate']).toBeUndefined()
    expect((await anonymous.json()).message).toBe('Sign in to Vesto to continue.')

    const page = await request.get('/', { maxRedirects: 0 })
    expect(page.status()).toBe(302)
    expect(page.headers().location).toBe('/login')

    expect((await request.get('/api/healthz')).status()).toBe(200)
  })

  test('still accepts a valid Basic header on the API for scripts', async ({ request }) => {
    const script = await request.get('/api/assets', {
      headers: { authorization: basicAuthHeader(AUTH_USER, AUTH_PASSWORD) },
    })
    expect(script.status()).toBe(200)
    expect(Array.isArray((await script.json()).items)).toBe(true)

    const wrong = await request.get('/api/assets', {
      headers: { authorization: basicAuthHeader(AUTH_USER, 'not-the-password') },
    })
    expect(wrong.status()).toBe(401)
    expect(wrong.headers()['www-authenticate']).toBeUndefined()

    // Leave the shared throttle at zero for the rest of the suite.
    await request.get('/api/assets', { headers: { authorization: basicAuthHeader(AUTH_USER, AUTH_PASSWORD) } })
  })
})

test.describe('signed in', () => {
  test.use({ storageState: OWNER_STORAGE_STATE })

  test('sends a signed-in visitor on from the sign-in page', async ({ page }) => {
    await page.goto('/login')
    await expect(page).toHaveURL(/localhost:\d+\/$/)
    await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
  })

  test('signs out from the Account menu', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Account' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()

    await expect(page).toHaveURL(/\/login\?reason=signed-out$/)
    await expect(page.getByRole('status')).toHaveText('You have signed out.')

    await page.goto('/')
    await expect(page).toHaveURL(/\/login$/)
  })

  test('goes to the sign-in page when the session lapses during the 45-second poll', async ({ page, context }) => {
    await page.clock.install()
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Net worth' })).toBeVisible()
    await page.waitForLoadState('networkidle')

    // The session ends while the page is open.
    await context.clearCookies({ name: 'nuxt-auth-session' })

    await page.clock.fastForward('00:46')
    await expect(page).toHaveURL(/\/login\?reason=expired$/)
    await expect(page.getByRole('status')).toHaveText('Your session has ended. Sign in again to continue.')
  })
})
