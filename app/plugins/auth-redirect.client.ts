import { loginLocation } from '~~/shared/utils/auth-policy'
import { isLapsedSessionResponse, requestUrlOf } from '~/utils/auth-redirect'

const REDIRECT_MARK_KEY = 'vesto:auth-redirect-at'

/**
 * A page that keeps bouncing straight back with a 401 would otherwise reload
 * forever. Within this window the 401 is left to the page's error banner.
 */
const REDIRECT_COOLDOWN_MS = 15_000

function redirectedRecently(now: number): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(REDIRECT_MARK_KEY))
    return last > 0 && now >= last && now - last < REDIRECT_COOLDOWN_MS
  }
  catch {
    return false
  }
}

function markRedirect(now: number) {
  try {
    window.sessionStorage.setItem(REDIRECT_MARK_KEY, String(now))
  }
  catch {
    // Blocked storage only loses the loop guard.
  }
}

/**
 * When the session lapses while the page is open (the 45-second poll is the
 * usual first to notice), go to the sign-in page and come back here after,
 * instead of failing quietly.
 *
 * This wraps `window.fetch` rather than `$fetch`: Nuxt binds the auto-imported
 * `$fetch` when the app loads, before plugins run, so replacing it here would
 * not reach the app's own calls. ofetch looks up `globalThis.fetch` on every
 * request, so every `$fetch` in the app passes through this.
 */
export default defineNuxtPlugin(() => {
  const nativeFetch = window.fetch.bind(window)
  let redirecting = false

  function redirectIfSessionLapsed(input: RequestInfo | URL, status: number) {
    if (redirecting) return
    if (!isLapsedSessionResponse(status, requestUrlOf(input), window.location)) return

    const now = Date.now()
    if (redirectedRecently(now)) return

    redirecting = true
    markRedirect(now)
    window.location.assign(loginLocation(`${window.location.pathname}${window.location.search}`, 'expired'))
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await nativeFetch(input, init)
    if (response.status === 401) redirectIfSessionLapsed(input, response.status)
    return response
  }
})
