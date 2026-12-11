import { classifyRequestFailure } from '~~/shared/utils/request-failure'
import { toUserMessage } from '~/utils/errors'

/** The message the API wrote for this response, when it wrote one. */
function serverMessage(error: unknown): string | null {
  const data = (error as { data?: { message?: unknown } } | null)?.data
  const message = typeof data?.message === 'string' ? data.message.trim() : ''
  return message || null
}

function errorName(error: unknown): string {
  const value = error as { name?: unknown } | null
  return typeof value?.name === 'string' ? value.name : ''
}

function errorCode(error: unknown): string {
  const value = error as { code?: unknown } | null
  return typeof value?.code === 'string' ? value.code : ''
}

/**
 * A sign-in endpoint's 4xx is written for a person: a wrong password, an
 * unknown passkey, a lockout. A 5xx is described the way the rest of the page
 * describes one, so an unexpected server error does not leak its text.
 */
function httpMessage(error: unknown, status: number | null, fallback: string): string {
  if (status !== null && status < 500) return serverMessage(error) ?? fallback
  return toUserMessage(error)
}

/**
 * The browser's own WebAuthn failures, as @simplewebauthn/browser reports them.
 * `NotAllowedError` covers both "cancelled" and "timed out"; the browser does
 * not say which, on purpose.
 */
function browserPasskeyMessage(error: unknown, action: 'add' | 'sign-in'): string | null {
  const code = errorCode(error)
  const name = errorName(error)

  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || name === 'InvalidStateError') {
    return 'This password manager or device already holds a Vesto passkey.'
  }
  if (name === 'NotAllowedError' || code === 'ERROR_CEREMONY_ABORTED') {
    return action === 'add'
      ? 'No passkey was added. The request was cancelled or timed out.'
      : 'Passkey sign-in was cancelled or timed out.'
  }
  if (name === 'SecurityError' || code === 'ERROR_INVALID_DOMAIN' || code === 'ERROR_INVALID_RP_ID') {
    return 'This address cannot use passkeys. Open Vesto at its usual address and try again.'
  }
  if (name === 'NotSupportedError' || code === 'ERROR_MALFORMED_PUBKEYCREDPARAMS') {
    return 'This browser or device cannot create a passkey Vesto accepts.'
  }

  return null
}

/** A plain sentence for a failed passkey sign-in or registration. */
export function passkeyErrorMessage(error: unknown, action: 'add' | 'sign-in'): string {
  const fallback = action === 'add' ? 'The passkey could not be added.' : 'Passkey sign-in failed.'
  const failure = classifyRequestFailure(error)
  if (failure.kind === 'http') return httpMessage(error, failure.status, fallback)

  // Before the timeout check: a cancelled ceremony is an `AbortError`, which
  // would otherwise read as a slow server.
  const browser = browserPasskeyMessage(error, action)
  if (browser) return browser

  return failure.kind === 'failed' ? fallback : toUserMessage(error)
}

/** A plain sentence for a failed password sign-in. */
export function passwordErrorMessage(error: unknown): string {
  const failure = classifyRequestFailure(error)
  if (failure.kind === 'http') {
    return httpMessage(error, failure.status, `Sign-in failed (HTTP ${failure.status}).`)
  }

  return failure.kind === 'failed' ? 'Sign-in failed.' : toUserMessage(error)
}
