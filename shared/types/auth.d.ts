// The owner's session, as nuxt-auth-utils stores it. See server/utils/owner-session.ts.
declare module '#auth-utils' {
  interface User {
    name: string
  }

  interface UserSession {
    method?: 'password' | 'passkey'
    /** Epoch ms of the sign-in. */
    loggedInAt?: number
    /** Epoch ms of the last reseal; the 30 days count from here. */
    refreshedAt?: number
  }
}

export {}
