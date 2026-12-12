import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp, eventHandler, toNodeListener } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  classifyRoute,
  requestPathname,
  runAuthGate,
  sessionNeedsRefresh,
  type GateSession,
} from '~~/server/utils/auth-gate'
import type { AuthSettings } from '~~/server/utils/auth-settings'
import { createLoginThrottle, type LoginThrottle } from '~~/server/utils/login-throttle'
import { SESSION_REFRESH_INTERVAL_MS } from '~~/shared/utils/auth-policy'

const USER = 'vesto'
const PASSWORD = 'correct horse battery staple'
const APP_SECRET = 'a'.repeat(32)

function basic(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`
}

interface GateState {
  settings: AuthSettings
  session: GateSession | null
  refreshes: number
  now: number
  throttle: LoginThrottle
  /** The error behind the last error response. Nitro writes its message into the body; bare h3 does not. */
  lastError: { message?: string } | null
}

const state = {} as GateState

function resetState(overrides: Partial<AuthSettings> = {}) {
  state.settings = { user: USER, password: PASSWORD, appSecret: APP_SECRET, production: true, ...overrides }
  state.session = null
  state.refreshes = 0
  state.lastError = null
  state.now = Date.UTC(2026, 11, 12)
  // Two free failures, then 1 s doubling, so the lockout is quick to reach.
  state.throttle = createLoginThrottle(
    { freeAttempts: 2, baseDelayMs: 1_000, maxDelayMs: 8_000, forgetAfterMs: 60_000, maxKeys: 10 },
    () => state.now,
  )
}

function signIn(refreshedAt?: number) {
  state.session = { user: { name: USER }, refreshedAt }
}

let server: Server
let origin: string

beforeAll(async () => {
  // The real decision function in front of a stand-in for the app, so the
  // tests see status codes and headers as a client would.
  const app = createApp({
    onError(error) {
      state.lastError = error
    },
  })
  app.use(eventHandler(event => runAuthGate(event, {
    settings: state.settings,
    readSession: async () => state.session,
    refreshSession: async () => {
      state.refreshes += 1
    },
    throttle: state.throttle,
    now: () => state.now,
  })))
  app.use(eventHandler(() => ({ reached: true })))

  server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

beforeEach(() => {
  resetState()
})

function send(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${origin}${path}`, { redirect: 'manual', ...init })
}

/** `fetch` resolves dot segments before sending; this sends the path as written. */
function sendRaw(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(origin, { path, method: 'GET' }, (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.on('error', reject)
    request.end()
  })
}

describe('public paths', () => {
  it('serves the health check, static files and build assets without a session', async () => {
    for (const path of ['/api/healthz', '/favicon.ico', '/robots.txt', '/_nuxt/entry.js', '/__nuxt_island/x']) {
      const response = await send(path)
      expect(response.status, path).toBe(200)
    }
  })

  it('checks a path that climbs out of a public prefix as the path it reaches', async () => {
    expect(await sendRaw('/_nuxt/../api/assets')).toBe(401)
    expect(await sendRaw('/_nuxt/%2e%2e/api/assets')).toBe(401)
    expect(await sendRaw('/api/healthz/../assets')).toBe(401)
  })

  it('serves the sign-in page and the sign-in endpoints without a session', async () => {
    expect((await send('/login')).status).toBe(200)
    expect((await send('/api/auth/login', { method: 'POST' })).status).toBe(200)
    expect((await send('/api/webauthn/authenticate', { method: 'POST' })).status).toBe(200)
    expect((await send('/api/_auth/session')).status).toBe(200)
    expect((await send('/api/_auth/session', { method: 'DELETE' })).status).toBe(200)
  })

  it('does not treat registering a passkey as signing in', async () => {
    expect((await send('/api/webauthn/register', { method: 'POST' })).status).toBe(401)
  })
})

describe('without a session', () => {
  it('sends a page to the sign-in page, keeping where it was going', async () => {
    const home = await send('/')
    expect(home.status).toBe(302)
    expect(home.headers.get('location')).toBe('/login')

    const deep = await send('/reports?year=2026')
    expect(deep.status).toBe(302)
    expect(deep.headers.get('location')).toBe('/login?redirect=%2Freports%3Fyear%3D2026')

    const head = await send('/', { method: 'HEAD' })
    expect(head.status).toBe(302)
  })

  it('answers the API with a plain 401 that never asks for Basic credentials', async () => {
    const response = await send('/api/assets')
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBeNull()

    const body = await response.json() as { statusMessage?: string }
    expect(body.statusMessage).toBe('Authentication required')
    expect(state.lastError?.message).toBe('Sign in to Vesto to continue.')
  })

  it('refuses a non-GET page request rather than redirecting it', async () => {
    const response = await send('/', { method: 'POST' })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBeNull()
  })
})

describe('Basic credentials for scripts', () => {
  it('accepts a valid Basic header on the API', async () => {
    const response = await send('/api/assets', { headers: { authorization: basic(USER, PASSWORD) } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reached: true })
  })

  it('rejects wrong credentials and other schemes without a challenge', async () => {
    for (const authorization of [basic(USER, 'wrong'), basic('someone', PASSWORD), 'Bearer token']) {
      resetState()
      const response = await send('/api/assets', { headers: { authorization } })
      expect(response.status, authorization).toBe(401)
      expect(response.headers.get('www-authenticate')).toBeNull()
    }
  })

  it('does not open pages: a browser signs in instead', async () => {
    const response = await send('/', { headers: { authorization: basic(USER, PASSWORD) } })
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/login')
  })

  it('locks out repeated wrong passwords, even a right one during the lockout', async () => {
    const wrong = { headers: { authorization: basic(USER, 'wrong') } }
    const right = { headers: { authorization: basic(USER, PASSWORD) } }

    expect((await send('/api/assets', wrong)).status).toBe(401)
    expect((await send('/api/assets', wrong)).status).toBe(401)

    const locked = await send('/api/assets', right)
    expect(locked.status).toBe(429)
    expect(locked.headers.get('retry-after')).toBe('1')
    expect(state.lastError?.message).toContain('Try again in 1 second, or sign in with a passkey')

    state.now += 1_000
    expect((await send('/api/assets', right)).status).toBe(200)

    // A success starts the count again.
    expect((await send('/api/assets', wrong)).status).toBe(401)
    expect((await send('/api/assets', right)).status).toBe(200)
  })
})

describe('with a session', () => {
  it('serves pages and the API', async () => {
    signIn(state.now)
    expect((await send('/')).status).toBe(200)
    expect((await send('/api/assets')).status).toBe(200)
    expect((await send('/api/webauthn/register', { method: 'POST' })).status).toBe(200)
  })

  it('sends a signed-in visitor on from the sign-in page, only to a path on this site', async () => {
    signIn(state.now)

    const home = await send('/login')
    expect(home.status).toBe(302)
    expect(home.headers.get('location')).toBe('/')

    const back = await send('/login?redirect=%2Freports%3Fyear%3D2026')
    expect(back.headers.get('location')).toBe('/reports?year=2026')

    for (const target of ['https://evil.example/', '//evil.example/', '/\\evil.example', '/api/assets']) {
      const response = await send(`/login?redirect=${encodeURIComponent(target)}`)
      expect(response.headers.get('location'), target).toBe('/')
    }
  })

  it('reseals the session at most once a day', async () => {
    signIn(state.now - 1_000)
    await send('/api/assets')
    expect(state.refreshes).toBe(0)

    signIn(state.now - SESSION_REFRESH_INTERVAL_MS)
    await send('/')
    expect(state.refreshes).toBe(1)

    signIn()
    await send('/api/assets')
    expect(state.refreshes).toBe(2)
  })
})

describe('configuration', () => {
  it('fails closed in production without the password', async () => {
    resetState({ password: '' })
    expect((await send('/')).status).toBe(503)
    expect((await send('/login')).status).toBe(503)
    expect((await send('/api/assets')).status).toBe(503)
    expect((await send('/api/auth/login', { method: 'POST' })).status).toBe(503)
    expect((await send('/api/healthz')).status).toBe(200)
  })

  it('fails closed in production without a long enough app secret', async () => {
    for (const appSecret of ['', 'too-short']) {
      resetState({ appSecret })
      expect((await send('/')).status, appSecret).toBe(503)
      expect((await send('/api/assets')).status, appSecret).toBe(503)
    }
  })

  it('stays open in development without a password', async () => {
    resetState({ production: false, password: '', appSecret: '' })
    expect((await send('/')).status).toBe(200)
    expect((await send('/api/assets')).status).toBe(200)
  })

  it('enforces sign-in in development once a password is set', async () => {
    resetState({ production: false, appSecret: '' })
    expect((await send('/')).status).toBe(302)
    expect((await send('/api/assets')).status).toBe(401)
  })
})

describe('route decisions', () => {
  it('normalises the request path as a URL parser would', () => {
    expect(requestPathname('/api/assets?x=1')).toBe('/api/assets')
    expect(requestPathname('/_nuxt/../api/assets')).toBe('/api/assets')
    expect(requestPathname('/_nuxt/%2E%2E/api/assets')).toBe('/api/assets')
    expect(requestPathname('//evil.example/api/assets')).toBe('/evil.example/api/assets')
    expect(requestPathname('\\api\\assets')).toBe('/api/assets')
  })

  it('classifies each kind of route', () => {
    expect(classifyRoute('/api/healthz')).toBe('static')
    expect(classifyRoute('/_nuxt/app.js')).toBe('static')
    expect(classifyRoute('/__nuxt_error')).toBe('static')
    expect(classifyRoute('/login')).toBe('login-page')
    expect(classifyRoute('/api/auth/login')).toBe('sign-in')
    expect(classifyRoute('/api/webauthn/authenticate')).toBe('sign-in')
    expect(classifyRoute('/api/_auth/session')).toBe('sign-in')
    expect(classifyRoute('/api/webauthn/register')).toBe('api')
    expect(classifyRoute('/api/passkeys')).toBe('api')
    expect(classifyRoute('/api')).toBe('api')
    expect(classifyRoute('/')).toBe('page')
    expect(classifyRoute('/login/extra')).toBe('page')
    expect(classifyRoute('/apix')).toBe('page')
  })

  it('refreshes a session that is a day old or has no timestamp', () => {
    const now = Date.UTC(2026, 11, 12)
    expect(sessionNeedsRefresh({ refreshedAt: now - 1 }, now)).toBe(false)
    expect(sessionNeedsRefresh({ refreshedAt: now - SESSION_REFRESH_INTERVAL_MS }, now)).toBe(true)
    expect(sessionNeedsRefresh({}, now)).toBe(true)
    expect(sessionNeedsRefresh({ refreshedAt: 'soon' }, now)).toBe(true)
  })
})
