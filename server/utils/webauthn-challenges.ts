import { createError } from 'h3'

/**
 * Single-use WebAuthn challenges, keyed by the attempt id nuxt-auth-utils
 * returns with the options.
 *
 * Without a stored challenge the module verifies against an empty one, so a
 * captured response could be replayed. Each challenge is handed back once and
 * expires after a few minutes. The app runs as one process, so memory is
 * enough; a restart only cancels sign-ins in flight. The number of pending
 * challenges is capped because the sign-in endpoint is public.
 */
export interface ChallengeStoreOptions {
  ttlMs: number
  maxPending: number
}

export const DEFAULT_CHALLENGE_STORE: ChallengeStoreOptions = {
  ttlMs: 5 * 60_000,
  maxPending: 200,
}

export interface ChallengeStore {
  store: (attemptId: string, challenge: string) => void
  /** The challenge for `attemptId`, removed as it is read; null when unknown or expired. */
  take: (attemptId: string) => string | null
  readonly size: number
}

export function createChallengeStore(
  options: ChallengeStoreOptions = DEFAULT_CHALLENGE_STORE,
  now: () => number = Date.now,
): ChallengeStore {
  const pending = new Map<string, { challenge: string, expiresAt: number }>()

  function dropExpired() {
    const at = now()
    for (const [attemptId, entry] of pending) {
      if (entry.expiresAt <= at) pending.delete(attemptId)
    }
  }

  return {
    store(attemptId, challenge) {
      dropExpired()
      while (pending.size >= options.maxPending) {
        const oldest = pending.keys().next().value
        if (oldest === undefined) break
        pending.delete(oldest)
      }
      pending.set(attemptId, { challenge, expiresAt: now() + options.ttlMs })
    },

    take(attemptId) {
      const entry = pending.get(attemptId)
      pending.delete(attemptId)
      if (!entry || entry.expiresAt <= now()) return null
      return entry.challenge
    },

    get size() {
      return pending.size
    },
  }
}

/** Separate stores, so a challenge issued for one ceremony cannot finish the other. */
export const registrationChallenges = createChallengeStore()
export const authenticationChallenges = createChallengeStore()

export function takeChallengeOrThrow(store: ChallengeStore, attemptId: string): string {
  const challenge = store.take(attemptId)
  if (challenge) return challenge

  throw createError({
    statusCode: 400,
    statusMessage: 'Passkey request expired',
    message: 'This passkey request has expired. Try again.',
  })
}
