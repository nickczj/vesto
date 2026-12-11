import { runAuthGate } from '~~/server/utils/auth-gate'
import { readAuthSettings } from '~~/server/utils/auth-settings'
import { passwordThrottle } from '~~/server/utils/login-throttle'
import { readOwnerSession, refreshOwnerSession } from '~~/server/utils/owner-session'

/**
 * A second layer in front of the app. Ingress is already Tailscale-only, but
 * other containers on the shared Docker networks can reach the app directly.
 *
 * Pages need a session: a visitor without one is sent to `/login`. The API
 * takes a session or, for the snapshot sidecar and curl, a valid Basic header.
 * Nothing ever answers with `WWW-Authenticate`, so the browser's own password
 * dialog never appears. The decisions live in `server/utils/auth-gate.ts`.
 */
export default defineEventHandler(event => runAuthGate(event, {
  settings: readAuthSettings(),
  readSession: readOwnerSession,
  refreshSession: refreshOwnerSession,
  throttle: passwordThrottle,
}))
