import type { H3Event } from 'h3'
import { createError, getHeader, getQuery, getRequestIP, sendRedirect, setResponseHeader } from 'h3'
import {
  AUTH_ENDPOINTS,
  LOGIN_PATH,
  SESSION_REFRESH_INTERVAL_MS,
  loginLocation,
  safeReturnPath,
} from '~~/shared/utils/auth-policy'
import { authReadiness, type AuthSettings } from '~~/server/utils/auth-settings'
import { isAuthorized } from '~~/server/utils/basic-auth'
import { describeRetryAfter, retryAfterSeconds, type LoginThrottle } from '~~/server/utils/login-throttle'

/**
 * - `static`: the deploy health check and build assets; never checked.
 * - `login-page`: public, but a signed-in visitor is sent on.
 * - `sign-in`: the endpoints that create or end a session; public.
 * - `api`: a session, or a valid Basic header for scripts.
 * - `page`: a session; otherwise the sign-in page.
 */
export type RouteKind = 'static' | 'login-page' | 'sign-in' | 'api' | 'page'

const STATIC_PATHS = new Set(['/api/healthz', '/favicon.ico', '/robots.txt'])
const STATIC_PREFIXES = ['/_nuxt/', '/__nuxt']
const SIGN_IN_PATHS = new Set<string>([
  AUTH_ENDPOINTS.passwordLogin,
  AUTH_ENDPOINTS.passkeyAuthenticate,
  AUTH_ENDPOINTS.session,
])

/**
 * The request path with dot segments resolved, as a URL parser sees it, so
 * `/_nuxt/../api/assets` is checked as `/api/assets`. The Host header plays no
 * part: a malformed one must not turn into a server error.
 */
export function requestPathname(rawPath: string): string {
  try {
    return new URL(rawPath.replace(/^[/\\]+/, '/'), 'http://vesto.invalid').pathname
  }
  catch {
    return '/'
  }
}

export function classifyRoute(pathname: string): RouteKind {
  if (STATIC_PATHS.has(pathname) || STATIC_PREFIXES.some(prefix => pathname.startsWith(prefix))) {
    return 'static'
  }
  if (pathname === LOGIN_PATH) return 'login-page'
  if (SIGN_IN_PATHS.has(pathname)) return 'sign-in'
  if (pathname === '/api' || pathname.startsWith('/api/')) return 'api'
  return 'page'
}

export interface GateSession {
  user?: unknown
  refreshedAt?: unknown
}

export interface AuthGateDeps {
  settings: AuthSettings
  /** The signed-in session, or null. Must not create a session cookie. */
  readSession: (event: H3Event) => Promise<GateSession | null>
  /** Reseal the session so its 30 days start again. */
  refreshSession: (event: H3Event) => Promise<void>
  throttle: LoginThrottle
  now?: () => number
}

export function sessionNeedsRefresh(session: GateSession, now: number): boolean {
  const refreshedAt = Number(session.refreshedAt)
  return !Number.isFinite(refreshedAt) || now - refreshedAt >= SESSION_REFRESH_INTERVAL_MS
}

/** The TCP peer, never `X-Forwarded-For`; see `login-throttle.ts`. */
export function peerKey(event: H3Event): string {
  return getRequestIP(event) ?? 'unknown'
}

/** Refuse a password check while the peer is locked out. */
export function assertNotThrottled(event: H3Event, throttle: LoginThrottle, key: string): void {
  const waitMs = throttle.retryAfterMs(key)
  if (waitMs <= 0) return

  setResponseHeader(event, 'Retry-After', retryAfterSeconds(waitMs))
  throw createError({
    statusCode: 429,
    statusMessage: 'Too many failed sign-in attempts',
    message: `Too many failed password attempts. Try again in ${describeRetryAfter(waitMs)}, or sign in with a passkey.`,
  })
}

const BASIC_SCHEME = /^\s*basic\s/i

/** True for a valid Basic header. Never asks for one: no `WWW-Authenticate`. */
function acceptsBasic(event: H3Event, deps: AuthGateDeps): boolean {
  const header = getHeader(event, 'authorization')
  if (!header || !BASIC_SCHEME.test(header)) return false

  const key = peerKey(event)
  assertNotThrottled(event, deps.throttle, key)

  if (isAuthorized(header, { user: deps.settings.user, password: deps.settings.password })) {
    deps.throttle.recordSuccess(key)
    return true
  }

  deps.throttle.recordFailure(key)
  return false
}

/**
 * Decide one request. Returns once the request may continue; otherwise it
 * redirects or throws. The browser's Basic dialog is never triggered: a page
 * goes to `/login` and the API answers a plain 401.
 */
export async function runAuthGate(event: H3Event, deps: AuthGateDeps): Promise<void> {
  const kind = classifyRoute(requestPathname(event.path))
  if (kind === 'static') return

  const readiness = authReadiness(deps.settings)
  if (readiness === 'open') return
  if (readiness === 'misconfigured') {
    // Production without NUXT_AUTH_PASSWORD or NUXT_APP_SECRET fails closed
    // rather than serving the balance sheet, or a sign-in form that cannot work.
    throw createError({ statusCode: 503, statusMessage: 'Authentication is not configured' })
  }

  if (kind === 'sign-in') return

  const session = await deps.readSession(event)
  if (session) {
    if (kind === 'login-page') {
      await sendRedirect(event, safeReturnPath(getQuery(event).redirect), 302)
      return
    }

    if (sessionNeedsRefresh(session, (deps.now ?? Date.now)())) {
      await deps.refreshSession(event)
    }
    return
  }

  if (kind === 'login-page') return

  if (kind === 'api') {
    if (acceptsBasic(event, deps)) return

    throw createError({
      statusCode: 401,
      statusMessage: 'Authentication required',
      message: 'Sign in to Vesto to continue.',
    })
  }

  const method = event.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD') {
    await sendRedirect(event, loginLocation(event.path), 302)
    return
  }

  throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
}
