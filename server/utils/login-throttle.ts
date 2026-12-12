/**
 * Slows down repeated wrong passwords, on the sign-in form and in Basic
 * headers alike.
 *
 * Attempts are counted per TCP peer, not per `X-Forwarded-For`: a container on
 * the shared Docker network can reach the app directly and set that header to
 * anything. Behind Traefik every browser shares Traefik's address, so the
 * limit is effectively global for people, while the `snapshot` sidecar, which
 * connects directly, keeps a bucket of its own. Passkeys are not affected.
 *
 * State lives in memory: a restart forgets it, which is acceptable for one
 * owner and a long random password.
 */
export interface LoginThrottleOptions {
  /** Failures allowed before the first lockout. */
  freeAttempts: number
  /** The first lockout; each further failure doubles it. */
  baseDelayMs: number
  maxDelayMs: number
  /** A key with no failure for this long starts again from zero. */
  forgetAfterMs: number
  /** Bound on remembered keys, so a flood of peers cannot grow the map. */
  maxKeys: number
}

export const DEFAULT_LOGIN_THROTTLE: LoginThrottleOptions = {
  freeAttempts: 5,
  baseDelayMs: 30_000,
  maxDelayMs: 15 * 60_000,
  forgetAfterMs: 60 * 60_000,
  maxKeys: 1000,
}

interface FailureRecord {
  failures: number
  lastFailureAt: number
  lockedUntil: number
}

export interface LoginThrottle {
  /** Milliseconds until `key` may try again; 0 when it may try now. */
  retryAfterMs: (key: string) => number
  recordFailure: (key: string) => void
  recordSuccess: (key: string) => void
}

export function createLoginThrottle(
  options: LoginThrottleOptions = DEFAULT_LOGIN_THROTTLE,
  now: () => number = Date.now,
): LoginThrottle {
  const records = new Map<string, FailureRecord>()

  function current(key: string): FailureRecord | null {
    const record = records.get(key)
    if (!record) return null

    if (now() - record.lastFailureAt >= options.forgetAfterMs) {
      records.delete(key)
      return null
    }

    return record
  }

  function prune() {
    for (const key of records.keys()) current(key)

    // Still full after dropping forgotten keys: drop the oldest. Map order is
    // insertion order, and a failing key is re-inserted on every failure.
    while (records.size >= options.maxKeys) {
      const oldest = records.keys().next().value
      if (oldest === undefined) break
      records.delete(oldest)
    }
  }

  return {
    retryAfterMs(key) {
      const record = current(key)
      if (!record) return 0
      return Math.max(0, record.lockedUntil - now())
    },

    recordFailure(key) {
      const previous = current(key)
      if (!previous) prune()

      const failures = (previous?.failures ?? 0) + 1
      const at = now()
      const lockedUntil = failures >= options.freeAttempts
        ? at + Math.min(options.maxDelayMs, options.baseDelayMs * 2 ** (failures - options.freeAttempts))
        : 0

      records.delete(key)
      records.set(key, { failures, lastFailureAt: at, lockedUntil })
    },

    recordSuccess(key) {
      records.delete(key)
    },
  }
}

/** The one throttle the sign-in form and the Basic check share. */
export const passwordThrottle = createLoginThrottle()

export function retryAfterSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000))
}

/** "Try again in 2 minutes", for the sign-in form. */
export function describeRetryAfter(ms: number): string {
  const seconds = retryAfterSeconds(ms)
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`

  const minutes = Math.ceil(seconds / 60)
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}
