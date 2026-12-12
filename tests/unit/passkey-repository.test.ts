import { beforeEach, describe, expect, it } from 'vitest'
import initDbPlugin from '~~/server/plugins/db-init'
import {
  deletePasskey,
  getPasskeyByCredentialId,
  getPasskeyById,
  insertPasskey,
  listPasskeys,
  listStoredPasskeys,
  recordPasskeyUse,
  type NewPasskey,
} from '~~/server/services/passkey-repository'
import { resetTestDatabase } from './setup'

const TEST_DB = '/tmp/vesto-v2-passkey-repository-test.db'

function passkey(overrides: Partial<NewPasskey> = {}): NewPasskey {
  return {
    credentialId: 'credential-1',
    publicKey: 'public-key-1',
    counter: 0,
    backedUp: true,
    transports: ['internal', 'hybrid'],
    aaguid: '00000000-0000-0000-0000-000000000000',
    name: '1Password',
    createdAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  }
}

describe('passkey repository', () => {
  beforeEach(() => {
    globalThis.__TEST_RUNTIME_CONFIG = {
      databasePath: TEST_DB,
      vestoGoBaseUrl: 'http://localhost:8080',
    }

    resetTestDatabase(TEST_DB)
    initDbPlugin()
  })

  it('stores a passkey and lists the oldest first, without its key material', () => {
    insertPasskey(passkey({ credentialId: 'newer', createdAt: '2026-12-12T01:00:00.000Z', name: 'Laptop' }))
    insertPasskey(passkey({ credentialId: 'older', createdAt: '2026-12-11T01:00:00.000Z', name: 'Phone' }))

    const items = listPasskeys()
    expect(items.map(item => item.name)).toEqual(['Phone', 'Laptop'])
    expect(items[0]).toEqual({
      id: expect.any(Number),
      name: 'Phone',
      createdAt: '2026-12-11T01:00:00.000Z',
      lastUsedAt: null,
      backedUp: true,
    })
    expect(Object.keys(items[0]!)).not.toContain('publicKey')
  })

  it('returns what verification needs, keeping only transports it knows', () => {
    insertPasskey(passkey({ transports: ['internal', 'smart-card', 'hybrid'] }))

    expect(getPasskeyByCredentialId('credential-1')).toEqual({
      id: expect.any(Number),
      credentialId: 'credential-1',
      publicKey: 'public-key-1',
      counter: 0,
      backedUp: true,
      transports: ['internal', 'hybrid'],
    })
    expect(getPasskeyByCredentialId('unknown')).toBeNull()
    expect(listStoredPasskeys()).toHaveLength(1)
  })

  it('trims the name and stores a blank one as no name', () => {
    expect(insertPasskey(passkey({ credentialId: 'a', name: '  Work laptop  ' })).name).toBe('Work laptop')
    expect(insertPasskey(passkey({ credentialId: 'b', name: '   ' })).name).toBeNull()
    expect(insertPasskey(passkey({ credentialId: 'c', name: null, transports: [] })).name).toBeNull()
    expect(getPasskeyByCredentialId('c')?.transports).toBeUndefined()
  })

  it('records each use: the counter, the backup state and when', () => {
    const created = insertPasskey(passkey())
    recordPasskeyUse('credential-1', { counter: 7, backedUp: false, usedAt: '2026-12-13T00:00:00.000Z' })

    expect(getPasskeyByCredentialId('credential-1')).toMatchObject({ counter: 7, backedUp: false })
    expect(getPasskeyById(created.id)?.lastUsedAt).toBe('2026-12-13T00:00:00.000Z')
  })

  it('refuses a second copy of the same credential', () => {
    insertPasskey(passkey())
    expect(() => insertPasskey(passkey())).toThrow(/UNIQUE/)
  })

  it('deletes by id and says when there was nothing to delete', () => {
    const created = insertPasskey(passkey())

    expect(deletePasskey(created.id)).toBe(true)
    expect(deletePasskey(created.id)).toBe(false)
    expect(listPasskeys()).toEqual([])
  })
})
