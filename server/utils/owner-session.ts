import type { H3Event } from 'h3'
import { getCookie } from 'h3'
import type { GateSession } from '~~/server/utils/auth-gate'
import { readAuthSettings } from '~~/server/utils/auth-settings'

/**
 * The owner's session, sealed into the `nuxt-auth-session` cookie by
 * nuxt-auth-utils with a key derived from `NUXT_APP_SECRET`. It holds no
 * secret: only who signed in, how, and when.
 */
export type SignInMethod = 'password' | 'passkey'

const DEFAULT_SESSION_COOKIE = 'nuxt-auth-session'

function sessionCookieName(): string {
  const name = (useRuntimeConfig() as { session?: { name?: unknown } }).session?.name
  return typeof name === 'string' && name ? name : DEFAULT_SESSION_COOKIE
}

/** An h3 event, or the portable event nuxt-auth-utils hands its callbacks. */
type WritableSessionEvent = Parameters<typeof replaceUserSession>[0]

export async function startOwnerSession(event: WritableSessionEvent, method: SignInMethod): Promise<void> {
  const now = Date.now()

  // Replace rather than merge, so nothing from an earlier session survives a
  // new sign-in.
  await replaceUserSession(event, {
    user: { name: readAuthSettings().user },
    method,
    loggedInAt: now,
    refreshedAt: now,
  })
}

/**
 * The signed-in session, or null. Reading a session that does not exist would
 * seal an empty one into the response, so a request without the cookie is
 * answered without touching the session at all.
 */
export async function readOwnerSession(event: H3Event): Promise<GateSession | null> {
  if (!getCookie(event, sessionCookieName())) return null

  const session = await getUserSession(event)
  return session.user ? session : null
}

/** Each write reseals the session and resets the cookie's 30 days. */
export async function refreshOwnerSession(event: H3Event): Promise<void> {
  await setUserSession(event, { refreshedAt: Date.now() })
}
