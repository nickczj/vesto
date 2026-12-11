import { request as httpRequest } from 'node:http'
import { expect, test } from '@playwright/test'
import { AUTH_PASSWORD, AUTH_USER, basicAuthHeader, PORT } from './support/auth'
import { SoftwareAuthenticator } from './support/software-authenticator'

/**
 * Behind Traefik the app sees `Host: finance.nickczj.com` and
 * `X-Forwarded-Proto: https` on a plain HTTP connection. A passkey ceremony
 * must then expect the origin `https://finance.nickczj.com` and the RP ID
 * `finance.nickczj.com`. A browser cannot be pointed at that name here, so a
 * software authenticator answers as one would.
 */
const PUBLIC_HOST = 'finance.nickczj.com'
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}`

interface ProxiedResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: any
}

function viaProxy(
  method: string,
  path: string,
  options: { body?: unknown, cookie?: string, forwardedProto?: string | null, authorization?: string } = {},
): Promise<ProxiedResponse> {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body)
  const headers: Record<string, string> = { host: PUBLIC_HOST, accept: 'application/json' }
  if (options.forwardedProto !== null) headers['x-forwarded-proto'] = options.forwardedProto ?? 'https'
  if (payload) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
  if (options.authorization) headers.authorization = options.authorization

  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: PORT, method, path, headers }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: unknown = text
        try {
          body = JSON.parse(text)
        }
        catch {
          // Not JSON; keep the text.
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body })
      })
    })
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

function sessionCookie(response: ProxiedResponse): string {
  const setCookie = response.headers['set-cookie'] ?? []
  const value = setCookie.map(line => line.split(';')[0]!).find(pair => pair.startsWith('nuxt-auth-session='))
  expect(value, 'session cookie').toBeDefined()
  return value!
}

test('a passkey ceremony behind the proxy expects https://finance.nickczj.com', async () => {
  const signIn = await viaProxy('POST', '/api/auth/login', { body: { username: AUTH_USER, password: AUTH_PASSWORD } })
  expect(signIn.status).toBe(200)
  const cookie = sessionCookie(signIn)

  const name = `E2E proxy ${Date.now()}`
  const user = { userName: AUTH_USER, displayName: 'Vesto', name }
  const authenticator = new SoftwareAuthenticator()

  // Registration: options name the public host as the RP ID.
  const creation = await viaProxy('POST', '/api/webauthn/register', { cookie, body: { user, verify: false } })
  expect(creation.status).toBe(200)
  const { creationOptions, attemptId } = creation.body
  expect(creationOptions.rp.id).toBe(PUBLIC_HOST)
  expect(creationOptions.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' })

  const attestation = authenticator.register(
    { challenge: creationOptions.challenge, rpId: creationOptions.rp.id, userId: creationOptions.user.id },
    PUBLIC_ORIGIN,
  )
  const registered = await viaProxy('POST', '/api/webauthn/register', {
    cookie,
    body: { user, attemptId, response: attestation, verify: true },
  })
  expect(registered.status, JSON.stringify(registered.body)).toBe(200)
  expect(registered.body.verified).toBe(true)

  try {
    // Sign-in at the public origin succeeds and starts a session.
    const request = await viaProxy('POST', '/api/webauthn/authenticate', { body: { verify: false } })
    expect(request.status).toBe(200)
    expect(request.body.requestOptions.rpId).toBe(PUBLIC_HOST)
    expect(request.body.requestOptions.userVerification).toBe('required')

    const assertion = authenticator.authenticate(
      { challenge: request.body.requestOptions.challenge, rpId: PUBLIC_HOST },
      PUBLIC_ORIGIN,
    )
    const signedIn = await viaProxy('POST', '/api/webauthn/authenticate', {
      body: { attemptId: request.body.attemptId, response: assertion, verify: true },
    })
    expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200)
    const passkeyCookie = sessionCookie(signedIn)
    expect((await viaProxy('GET', '/api/assets', { cookie: passkeyCookie })).status).toBe(200)

    // A challenge is good for one answer only.
    const replay = await viaProxy('POST', '/api/webauthn/authenticate', {
      body: { attemptId: request.body.attemptId, response: assertion, verify: true },
    })
    expect(replay.status).toBe(400)

    // Without X-Forwarded-Proto the app expects http://finance.nickczj.com,
    // so the same passkey answering for https is refused.
    const plain = await viaProxy('POST', '/api/webauthn/authenticate', { body: { verify: false }, forwardedProto: null })
    const mismatched = authenticator.authenticate(
      { challenge: plain.body.requestOptions.challenge, rpId: PUBLIC_HOST },
      PUBLIC_ORIGIN,
    )
    const refused = await viaProxy('POST', '/api/webauthn/authenticate', {
      forwardedProto: null,
      body: { attemptId: plain.body.attemptId, response: mismatched, verify: true },
    })
    expect(refused.status).toBe(400)
    expect(refused.headers['set-cookie']).toBeUndefined()
  }
  finally {
    const list = await viaProxy('GET', '/api/passkeys', { authorization: basicAuthHeader(AUTH_USER, AUTH_PASSWORD) })
    const created = (list.body.items as Array<{ id: number, name: string | null }>).find(item => item.name === name)
    if (created) {
      const removed = await viaProxy('DELETE', `/api/passkeys/${created.id}`, { authorization: basicAuthHeader(AUTH_USER, AUTH_PASSWORD) })
      expect(removed.status).toBe(200)
    }
  }
})
