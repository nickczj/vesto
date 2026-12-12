import { describe, expect, it } from 'vitest'
import { passkeyErrorMessage, passwordErrorMessage } from '~/utils/auth-errors'
import { isLapsedSessionResponse, requestUrlOf } from '~/utils/auth-redirect'

/** The shape `ofetch` throws when the other side answered with an error. */
function httpError(status: number, message?: string): Error {
  const error = new Error(`[POST] "/api/auth/login": ${status}`) as Error & {
    status: number
    statusCode: number
    data?: unknown
  }
  error.name = 'FetchError'
  error.status = status
  error.statusCode = status
  error.data = message ? { message } : undefined
  return error
}

/** The shape @simplewebauthn/browser throws. */
function webAuthnError(name: string, code: string): Error {
  const error = new Error('WebAuthn failed') as Error & { code: string }
  error.name = name
  error.code = code
  return error
}

const PAGE = { origin: 'https://finance.example', pathname: '/' }

describe('lapsed session detection', () => {
  it('treats a 401 from this site\'s API as a lapsed session', () => {
    expect(isLapsedSessionResponse(401, '/api/balance-sheet?refresh=stale', PAGE)).toBe(true)
    expect(isLapsedSessionResponse(401, 'https://finance.example/api/history', PAGE)).toBe(true)
    expect(isLapsedSessionResponse(401, '/api/webauthn/register', PAGE)).toBe(true)
  })

  it('leaves a sign-in attempt\'s 401 to the sign-in page', () => {
    for (const url of ['/api/auth/login', '/api/webauthn/authenticate', '/api/_auth/session']) {
      expect(isLapsedSessionResponse(401, url, PAGE), url).toBe(false)
    }
  })

  it('ignores other statuses, other sites and non-API paths', () => {
    expect(isLapsedSessionResponse(403, '/api/assets', PAGE)).toBe(false)
    expect(isLapsedSessionResponse(500, '/api/assets', PAGE)).toBe(false)
    expect(isLapsedSessionResponse(401, 'https://elsewhere.example/api/assets', PAGE)).toBe(false)
    expect(isLapsedSessionResponse(401, '/reports', PAGE)).toBe(false)
    expect(isLapsedSessionResponse(401, null, PAGE)).toBe(false)
  })

  it('never redirects from the sign-in page itself', () => {
    expect(isLapsedSessionResponse(401, '/api/assets', { ...PAGE, pathname: '/login' })).toBe(false)
  })

  it('reads the URL from whatever $fetch was given', () => {
    expect(requestUrlOf('/api/assets')).toBe('/api/assets')
    expect(requestUrlOf(new URL('https://finance.example/api/assets'))).toBe('https://finance.example/api/assets')
    expect(requestUrlOf(new Request('https://finance.example/api/assets'))).toBe('https://finance.example/api/assets')
    expect(requestUrlOf(42)).toBeNull()
  })
})

describe('sign-in error messages', () => {
  it('shows what a sign-in endpoint wrote for a 4xx', () => {
    expect(passwordErrorMessage(httpError(401, 'The username or password is incorrect.')))
      .toBe('The username or password is incorrect.')
    expect(passwordErrorMessage(httpError(429, 'Too many failed password attempts. Try again in 30 seconds, or sign in with a passkey.')))
      .toContain('Try again in 30 seconds')
    expect(passkeyErrorMessage(httpError(401, 'This passkey is not registered with Vesto.'), 'sign-in'))
      .toBe('This passkey is not registered with Vesto.')
  })

  it('falls back to a plain sentence when the 4xx says nothing', () => {
    expect(passwordErrorMessage(httpError(400))).toBe('Sign-in failed (HTTP 400).')
    expect(passkeyErrorMessage(httpError(400), 'add')).toBe('The passkey could not be added.')
  })

  it('does not pass on the text of an unexpected server error', () => {
    const leaked = httpError(500, 'SQLITE_BUSY: database is locked at /data/vesto-v2.db')
    expect(passwordErrorMessage(leaked)).toBe('The Vesto server returned an error (HTTP 500).')
    expect(passkeyErrorMessage(leaked, 'sign-in')).toBe('The Vesto server returned an error (HTTP 500).')
  })

  it('explains the browser\'s own passkey failures', () => {
    expect(passkeyErrorMessage(webAuthnError('NotAllowedError', 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'), 'sign-in'))
      .toBe('Passkey sign-in was cancelled or timed out.')
    expect(passkeyErrorMessage(webAuthnError('AbortError', 'ERROR_CEREMONY_ABORTED'), 'add'))
      .toBe('No passkey was added. The request was cancelled or timed out.')
    expect(passkeyErrorMessage(webAuthnError('InvalidStateError', 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'), 'add'))
      .toBe('This password manager or device already holds a Vesto passkey.')
    expect(passkeyErrorMessage(webAuthnError('SecurityError', 'ERROR_INVALID_RP_ID'), 'sign-in'))
      .toContain('This address cannot use passkeys')
  })

  it('says when Vesto did not answer', () => {
    const offline = new Error('[POST] "/api/auth/login": <no response> fetch failed')
    expect(passwordErrorMessage(offline)).toBe('The Vesto server did not respond.')
    expect(passkeyErrorMessage(offline, 'sign-in')).toBe('The Vesto server did not respond.')
  })

  it('has a fallback for anything else', () => {
    expect(passwordErrorMessage(new Error('odd'))).toBe('Sign-in failed.')
    expect(passkeyErrorMessage(new Error('odd'), 'sign-in')).toBe('Passkey sign-in failed.')
  })
})
