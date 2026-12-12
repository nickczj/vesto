/**
 * Sign-in rules shared by the server middleware, the sign-in endpoints and the
 * browser. There is one owner and no user accounts: a session, a passkey or the
 * password all identify the same person.
 */

/** A session lapses after this long without use. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

/**
 * A session in use is resealed at most this often. Each reseal restarts the
 * 30 days, so the expiry slides with use without a cookie on every request.
 */
export const SESSION_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000

export const LOGIN_PATH = '/login'

export const AUTH_ENDPOINTS = {
  passwordLogin: '/api/auth/login',
  passkeyAuthenticate: '/api/webauthn/authenticate',
  passkeyRegister: '/api/webauthn/register',
  /** nuxt-auth-utils' own route: `DELETE` signs out. */
  session: '/api/_auth/session',
} as const

/** Endpoints whose 401 is an answer to a sign-in attempt, not a lapsed session. */
export const SIGN_IN_ENDPOINTS: readonly string[] = [
  AUTH_ENDPOINTS.passwordLogin,
  AUTH_ENDPOINTS.passkeyAuthenticate,
  AUTH_ENDPOINTS.session,
]

export type SignInReason = 'expired' | 'signed-out'

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/

/**
 * Where to go after signing in. Only a path on this site is accepted, so a
 * crafted link cannot send a fresh session to another origin. API paths and the
 * sign-in page itself fall back to the balance sheet.
 */
export function safeReturnPath(raw: unknown): string {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return '/'
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/'
  if (CONTROL_CHARACTERS.test(value)) return '/'

  // Resolve against a placeholder origin and keep only the path and query:
  // anything that would leave it is refused, and dot segments are normalised.
  let resolved: URL
  try {
    resolved = new URL(value, 'https://vesto.invalid')
  }
  catch {
    return '/'
  }
  if (resolved.origin !== 'https://vesto.invalid') return '/'

  const path = resolved.pathname
  if (path === LOGIN_PATH || path.startsWith(`${LOGIN_PATH}/`) || path === '/api' || path.startsWith('/api/')) {
    return '/'
  }

  return `${path}${resolved.search}`
}

/** The sign-in page, carrying the page to come back to and why. */
export function loginLocation(returnPath: string, reason?: SignInReason): string {
  const params = new URLSearchParams()
  const target = safeReturnPath(returnPath)
  if (target !== '/') params.set('redirect', target)
  if (reason) params.set('reason', reason)

  const query = params.toString()
  return query ? `${LOGIN_PATH}?${query}` : LOGIN_PATH
}

export function isSignInEndpoint(path: string): boolean {
  return SIGN_IN_ENDPOINTS.includes(path)
}
