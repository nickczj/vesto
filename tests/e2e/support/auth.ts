/**
 * Throwaway credentials for the e2e server. The suite never sees a real
 * secret: these exist only in this file and the server it starts.
 */
export const PORT = 4173

/**
 * `localhost`, not 127.0.0.1: a WebAuthn relying party ID must be a domain,
 * and the app takes its RP ID from the request's hostname. Chromium treats
 * localhost as a secure context, so the `Secure` session cookie works over
 * plain HTTP here as it does over HTTPS in production.
 */
export const BASE_URL = `http://localhost:${PORT}`

export const AUTH_USER = 'vesto'
export const AUTH_PASSWORD = 'e2e-password'
export const APP_SECRET = 'e2e-only-app-secret-0123456789abcdef'

/** Written by `auth.setup.ts` after a password sign-in; not committed. */
export const OWNER_STORAGE_STATE = 'playwright/.auth/owner.json'

export const SIGNED_OUT = { cookies: [], origins: [] }

export function basicAuthHeader(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`
}
