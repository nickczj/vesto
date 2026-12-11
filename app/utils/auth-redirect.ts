import { isSignInEndpoint, LOGIN_PATH } from '~~/shared/utils/auth-policy'

export interface PageLocation {
  origin: string
  pathname: string
}

/** The URL a `$fetch` call was for, whether it was given a string, a URL or a Request. */
export function requestUrlOf(request: unknown): string | null {
  if (typeof request === 'string') return request
  if (request instanceof URL) return request.href
  if (typeof Request !== 'undefined' && request instanceof Request) return request.url
  return null
}

/**
 * True when a failed call means the session has lapsed, so the page should go
 * to the sign-in page rather than show an error: a 401 from this site's API.
 *
 * A sign-in endpoint's 401 answers a wrong password or an unknown passkey and
 * stays on the sign-in page, which itself never redirects.
 */
export function isLapsedSessionResponse(
  status: number,
  requestUrl: string | null,
  page: PageLocation,
): boolean {
  if (status !== 401 || !requestUrl) return false
  if (page.pathname === LOGIN_PATH) return false

  let url: URL
  try {
    url = new URL(requestUrl, page.origin)
  }
  catch {
    return false
  }
  if (url.origin !== page.origin) return false

  const path = url.pathname
  if (path !== '/api' && !path.startsWith('/api/')) return false

  return !isSignInEndpoint(path)
}
