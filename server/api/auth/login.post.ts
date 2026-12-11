import { passwordSignInSchema } from '~~/shared/validation/schemas'
import { assertNotThrottled, peerKey } from '~~/server/utils/auth-gate'
import { authReadiness, readAuthSettings } from '~~/server/utils/auth-settings'
import { credentialsMatch } from '~~/server/utils/basic-auth'
import { parseBodyWithSchema } from '~~/server/utils/http'
import { passwordThrottle } from '~~/server/utils/login-throttle'
import { startOwnerSession } from '~~/server/utils/owner-session'

/**
 * The password fallback. Repeated failures from one peer lock it out for a
 * growing period, shared with Basic headers; a passkey still works meanwhile.
 */
export default defineEventHandler(async (event) => {
  const settings = readAuthSettings()
  if (!settings.password || authReadiness(settings) !== 'ready') {
    throw createError({
      statusCode: 503,
      statusMessage: 'Password sign-in is not configured',
      message: 'Password sign-in is not configured on this server.',
    })
  }

  const key = peerKey(event)
  assertNotThrottled(event, passwordThrottle, key)

  const body = await parseBodyWithSchema(event, passwordSignInSchema)
  const matches = credentialsMatch(
    { user: body.username.trim(), password: body.password },
    { user: settings.user, password: settings.password },
  )

  if (!matches) {
    passwordThrottle.recordFailure(key)
    throw createError({
      statusCode: 401,
      statusMessage: 'Sign-in failed',
      message: 'The username or password is incorrect.',
    })
  }

  passwordThrottle.recordSuccess(key)
  await startOwnerSession(event, 'password')

  return { ok: true }
})
