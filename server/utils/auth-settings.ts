/** Nuxt refuses to derive a session key from an `appSecret` shorter than this. */
export const MIN_APP_SECRET_LENGTH = 32

export interface AuthSettings {
  /** `NUXT_AUTH_USER`: the owner's name, for the password form and Basic. */
  user: string
  /** `NUXT_AUTH_PASSWORD`: the fallback password, also accepted as Basic on `/api/*`. */
  password: string
  /** `NUXT_APP_SECRET`: Nuxt derives the session cookie key from it. */
  appSecret: string
  production: boolean
}

/**
 * - `ready`: sign-in is enforced.
 * - `open`: local development without a password; nothing is enforced.
 * - `misconfigured`: production without a required secret; fail closed.
 */
export type AuthReadiness = 'ready' | 'open' | 'misconfigured'

export function readAuthSettings(): AuthSettings {
  const config = useRuntimeConfig() as { authUser?: unknown, authPassword?: unknown, appSecret?: unknown }

  return {
    user: String(config.authUser || 'vesto'),
    password: String(config.authPassword || ''),
    // Nitro parses environment overrides, so a numeric-looking value arrives
    // as a number. Nuxt rejects that too; treat it as missing.
    appSecret: typeof config.appSecret === 'string' ? config.appSecret : '',
    production: process.env.NODE_ENV === 'production',
  }
}

export function authReadiness(settings: AuthSettings): AuthReadiness {
  // Nuxt generates an appSecret for `nuxt dev`, so only a production server
  // can be missing one.
  const hasSecret = settings.appSecret.length >= MIN_APP_SECRET_LENGTH

  if (settings.password && (hasSecret || !settings.production)) return 'ready'
  return settings.production ? 'misconfigured' : 'open'
}
