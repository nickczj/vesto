import { asc, eq } from 'drizzle-orm'
import type { AuthenticatorTransport } from '@simplewebauthn/server'
import type { PasskeySummary } from '~~/shared/types/passkeys'
import { passkeys } from '~~/server/database/schema'
import { useDb } from '~~/server/utils/db'

type PasskeyRow = typeof passkeys.$inferSelect

/** What verification needs, in the shape nuxt-auth-utils expects. */
export interface StoredPasskey {
  id: number
  credentialId: string
  publicKey: string
  counter: number
  backedUp: boolean
  transports: AuthenticatorTransport[] | undefined
}

export interface NewPasskey {
  credentialId: string
  publicKey: string
  counter: number
  backedUp: boolean
  /** As the browser reported them; unknown values are dropped when read back. */
  transports?: string[]
  aaguid?: string | null
  name?: string | null
  createdAt: string
}

const KNOWN_TRANSPORTS: readonly AuthenticatorTransport[] = ['ble', 'hybrid', 'internal', 'nfc', 'usb']

function isKnownTransport(value: unknown): value is AuthenticatorTransport {
  return KNOWN_TRANSPORTS.includes(value as AuthenticatorTransport)
}

function parseTransports(raw: string | null): AuthenticatorTransport[] | undefined {
  if (!raw) return undefined

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined

    const known = parsed.filter(isKnownTransport)
    return known.length > 0 ? known : undefined
  }
  catch {
    return undefined
  }
}

function toStored(row: PasskeyRow): StoredPasskey {
  return {
    id: row.id,
    credentialId: row.credentialId,
    publicKey: row.publicKey,
    counter: Number(row.counter),
    backedUp: Boolean(row.backedUp),
    transports: parseTransports(row.transports),
  }
}

function toSummary(row: PasskeyRow): PasskeySummary {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    backedUp: Boolean(row.backedUp),
  }
}

export function listPasskeys(): PasskeySummary[] {
  return useDb().select().from(passkeys).orderBy(asc(passkeys.createdAt), asc(passkeys.id)).all().map(toSummary)
}

export function listStoredPasskeys(): StoredPasskey[] {
  return useDb().select().from(passkeys).orderBy(asc(passkeys.id)).all().map(toStored)
}

export function getPasskeyByCredentialId(credentialId: string): StoredPasskey | null {
  const row = useDb().select().from(passkeys).where(eq(passkeys.credentialId, credentialId)).get()
  return row ? toStored(row) : null
}

export function getPasskeyById(id: number): PasskeySummary | null {
  const row = useDb().select().from(passkeys).where(eq(passkeys.id, id)).get()
  return row ? toSummary(row) : null
}

export function insertPasskey(input: NewPasskey): PasskeySummary {
  const row = useDb()
    .insert(passkeys)
    .values({
      credentialId: input.credentialId,
      publicKey: input.publicKey,
      counter: input.counter,
      backedUp: input.backedUp,
      transports: input.transports && input.transports.length > 0 ? JSON.stringify(input.transports) : null,
      aaguid: input.aaguid ?? null,
      name: input.name?.trim() || null,
      createdAt: input.createdAt,
    })
    .returning()
    .get()

  return toSummary(row)
}

/** After a sign-in: the authenticator's new counter and backup state. */
export function recordPasskeyUse(
  credentialId: string,
  use: { counter: number, backedUp: boolean, usedAt: string },
): void {
  useDb()
    .update(passkeys)
    .set({ counter: use.counter, backedUp: use.backedUp, lastUsedAt: use.usedAt })
    .where(eq(passkeys.credentialId, credentialId))
    .run()
}

export function deletePasskey(id: number): boolean {
  const result = useDb().delete(passkeys).where(eq(passkeys.id, id)).run()
  return result.changes > 0
}
