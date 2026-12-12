import { createError, defineEventHandler, isError } from 'h3'
import type { EventHandler, RequestEvent } from 'nuxt/server'

/**
 * nuxt-auth-utils lets SimpleWebAuthn's verification errors (wrong origin,
 * wrong RP ID, bad signature) escape as plain errors, which h3 turns into a
 * 500. They are a rejected passkey, not a server fault: log the reason, which
 * is what a proxy misconfiguration needs, and answer 400. Errors the handlers
 * raise on purpose keep their own status.
 */
export function withPasskeyErrors(handler: EventHandler, action: 'registration' | 'sign-in') {
  return defineEventHandler(async (event) => {
    try {
      // On Nuxt 4 the module's handler takes the h3 event and converts it
      // itself; passing it through keeps one portable event, and so one
      // session, per request.
      return await handler(event as unknown as RequestEvent)
    }
    catch (error) {
      if (isError(error)) throw error

      const reason = error instanceof Error ? error.message : String(error)
      console.warn(`[auth] passkey ${action} rejected: ${reason}`)

      throw createError({
        statusCode: 400,
        statusMessage: 'Passkey verification failed',
        message: action === 'registration'
          ? 'The passkey could not be verified, so it was not added. Try again.'
          : 'The passkey could not be verified. Try again, or sign in with the password.',
      })
    }
  })
}
