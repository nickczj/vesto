import { describe, expect, it } from 'vitest'
import {
  createLoginThrottle,
  describeRetryAfter,
  retryAfterSeconds,
  type LoginThrottleOptions,
} from '~~/server/utils/login-throttle'

const OPTIONS: LoginThrottleOptions = {
  freeAttempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 4_000,
  forgetAfterMs: 60_000,
  maxKeys: 3,
}

function setup() {
  let now = 0
  const throttle = createLoginThrottle(OPTIONS, () => now)
  return {
    throttle,
    advance(ms: number) {
      now += ms
    },
    fail(key: string, times: number) {
      for (let attempt = 0; attempt < times; attempt += 1) throttle.recordFailure(key)
    },
  }
}

describe('password throttle', () => {
  it('lets a few failures through, then locks out for longer each time', () => {
    const { throttle, advance, fail } = setup()

    fail('peer', 2)
    expect(throttle.retryAfterMs('peer')).toBe(0)

    fail('peer', 1)
    expect(throttle.retryAfterMs('peer')).toBe(1_000)

    advance(1_000)
    expect(throttle.retryAfterMs('peer')).toBe(0)

    fail('peer', 1)
    expect(throttle.retryAfterMs('peer')).toBe(2_000)

    advance(2_000)
    fail('peer', 1)
    expect(throttle.retryAfterMs('peer')).toBe(4_000)

    advance(4_000)
    fail('peer', 1)
    expect(throttle.retryAfterMs('peer')).toBe(4_000)
  })

  it('starts again after a success', () => {
    const { throttle, fail } = setup()
    fail('peer', 3)
    throttle.recordSuccess('peer')
    expect(throttle.retryAfterMs('peer')).toBe(0)

    fail('peer', 2)
    expect(throttle.retryAfterMs('peer')).toBe(0)
  })

  it('keeps peers apart', () => {
    const { throttle, fail } = setup()
    fail('traefik', 3)
    expect(throttle.retryAfterMs('traefik')).toBeGreaterThan(0)
    expect(throttle.retryAfterMs('snapshot')).toBe(0)
  })

  it('forgets a peer after a quiet spell', () => {
    const { throttle, advance, fail } = setup()
    fail('peer', 3)
    advance(OPTIONS.forgetAfterMs)
    expect(throttle.retryAfterMs('peer')).toBe(0)

    fail('peer', 1)
    expect(throttle.retryAfterMs('peer')).toBe(0)
  })

  it('remembers a bounded number of peers, dropping the oldest', () => {
    const { throttle, fail } = setup()
    fail('a', 3)
    fail('b', 3)
    fail('c', 3)
    fail('d', 1)

    expect(throttle.retryAfterMs('a')).toBe(0)
    expect(throttle.retryAfterMs('b')).toBeGreaterThan(0)
    expect(throttle.retryAfterMs('c')).toBeGreaterThan(0)
  })
})

describe('retry wording', () => {
  it('rounds up to whole seconds, never below one', () => {
    expect(retryAfterSeconds(0)).toBe(1)
    expect(retryAfterSeconds(1_000)).toBe(1)
    expect(retryAfterSeconds(1_001)).toBe(2)
  })

  it('says seconds under a minute and minutes after', () => {
    expect(describeRetryAfter(1_000)).toBe('1 second')
    expect(describeRetryAfter(30_000)).toBe('30 seconds')
    expect(describeRetryAfter(60_000)).toBe('1 minute')
    expect(describeRetryAfter(61_000)).toBe('2 minutes')
    expect(describeRetryAfter(15 * 60_000)).toBe('15 minutes')
  })
})
