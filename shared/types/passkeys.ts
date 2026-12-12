/** A registered passkey as the account menu lists it. Keys stay on the server. */
export interface PasskeySummary {
  id: number
  /** The name given when it was added, or null. */
  name: string | null
  createdAt: string
  lastUsedAt: string | null
  /** Synced by its provider (1Password, iCloud Keychain) rather than bound to one device. */
  backedUp: boolean
}

export interface PasskeyListResponse {
  items: PasskeySummary[]
}

export const DEFAULT_PASSKEY_NAME = 'Passkey'
