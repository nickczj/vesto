import { describe, expect, it } from 'vitest'
import {
  isSignInEndpoint,
  loginLocation,
  safeReturnPath,
} from '~~/shared/utils/auth-policy'

describe('return path after signing in', () => {
  it('keeps a path and query on this site', () => {
    expect(safeReturnPath('/')).toBe('/')
    expect(safeReturnPath('/reports?year=2026')).toBe('/reports?year=2026')
    expect(safeReturnPath(['/first', '/second'])).toBe('/first')
  })

  it('drops the fragment and resolves dot segments', () => {
    expect(safeReturnPath('/reports#top')).toBe('/reports')
    expect(safeReturnPath('/a/../b')).toBe('/b')
  })

  it('refuses anything that could leave the site', () => {
    for (const value of [
      'https://evil.example/',
      '//evil.example/',
      '/\\evil.example',
      'javascript:alert(1)',
      'reports',
      '/reports\nSet-Cookie: x=1',
      `/${'a'.repeat(2048)}`,
    ]) {
      expect(safeReturnPath(value), value).toBe('/')
    }
  })

  it('refuses the sign-in page and the API', () => {
    expect(safeReturnPath('/login')).toBe('/')
    expect(safeReturnPath('/login?redirect=/reports')).toBe('/')
    expect(safeReturnPath('/api/assets')).toBe('/')
    expect(safeReturnPath('/reports/../api/assets')).toBe('/')
  })

  it('falls back to the balance sheet for anything that is not a string', () => {
    expect(safeReturnPath(undefined)).toBe('/')
    expect(safeReturnPath(null)).toBe('/')
    expect(safeReturnPath(42)).toBe('/')
    expect(safeReturnPath('')).toBe('/')
  })
})

describe('sign-in page location', () => {
  it('carries the page to come back to and why', () => {
    expect(loginLocation('/')).toBe('/login')
    expect(loginLocation('/', 'signed-out')).toBe('/login?reason=signed-out')
    expect(loginLocation('/reports?year=2026', 'expired')).toBe('/login?redirect=%2Freports%3Fyear%3D2026&reason=expired')
  })

  it('never points back at itself or somewhere else', () => {
    expect(loginLocation('/login?redirect=/x')).toBe('/login')
    expect(loginLocation('//evil.example')).toBe('/login')
  })
})

describe('sign-in endpoints', () => {
  it('names the endpoints whose 401 answers a sign-in attempt', () => {
    expect(isSignInEndpoint('/api/auth/login')).toBe(true)
    expect(isSignInEndpoint('/api/webauthn/authenticate')).toBe(true)
    expect(isSignInEndpoint('/api/_auth/session')).toBe(true)
    expect(isSignInEndpoint('/api/webauthn/register')).toBe(false)
    expect(isSignInEndpoint('/api/balance-sheet')).toBe(false)
  })
})
