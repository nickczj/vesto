import { describe, expect, it } from 'vitest'
import { createChallengeStore, takeChallengeOrThrow } from '~~/server/utils/webauthn-challenges'

function setup() {
  let now = 0
  const store = createChallengeStore({ ttlMs: 1_000, maxPending: 2 }, () => now)
  return {
    store,
    advance(ms: number) {
      now += ms
    },
  }
}

describe('passkey challenges', () => {
  it('hands each challenge back once', () => {
    const { store } = setup()
    store.store('attempt-1', 'challenge-1')

    expect(store.take('attempt-1')).toBe('challenge-1')
    expect(store.take('attempt-1')).toBeNull()
    expect(store.take('unknown')).toBeNull()
  })

  it('expires a challenge that was not used in time', () => {
    const { store, advance } = setup()
    store.store('attempt-1', 'challenge-1')
    advance(1_000)

    expect(store.take('attempt-1')).toBeNull()
    expect(store.size).toBe(0)
  })

  it('drops the oldest pending challenge when full', () => {
    const { store } = setup()
    store.store('attempt-1', 'challenge-1')
    store.store('attempt-2', 'challenge-2')
    store.store('attempt-3', 'challenge-3')

    expect(store.size).toBe(2)
    expect(store.take('attempt-1')).toBeNull()
    expect(store.take('attempt-3')).toBe('challenge-3')
  })

  it('answers an unknown or used attempt with a 400 a person can read', () => {
    const { store } = setup()

    let caught: unknown
    try {
      takeChallengeOrThrow(store, 'missing')
    }
    catch (error) {
      caught = error
    }

    expect(caught).toMatchObject({
      statusCode: 400,
      message: 'This passkey request has expired. Try again.',
    })
  })
})
