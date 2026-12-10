import { describe, it, expect } from 'vitest'
import {
  DELIVERED_OVERLAP_MS, FULL_READ_EVERY_MS, SHORT_ABSENCE_MS,
  claimDelivery, deliveredSince, deliveryJitterMs, needsDeliveryCatchUp, noteDeliveredAll,
} from './deliver-once'

/** localStorage as the tabs of one browser share it. */
function shared() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) } }
}

describe('"delivered" is reported once, not once per tab', () => {
  it('three tabs hear one message: one of them reports it', () => {
    const store = shared()
    const heardAt = 1_000_000
    // Each tab decides a little later than the one before (their timers differ).
    const calls = [1_001_250, 1_001_340, 1_001_460].map(now => claimDelivery('conv', heardAt, now, store))
    expect(calls).toEqual([true, false, false])
  })

  it('a message that arrives AFTER the last report is reported again', () => {
    const store = shared()
    expect(claimDelivery('conv', 1_000_000, 1_001_200, store)).toBe(true)
    // heard at 1,005,000 — the earlier report (1,001,200) cannot have covered it
    expect(claimDelivery('conv', 1_005_000, 1_006_200, store)).toBe(true)
    expect(claimDelivery('conv', 1_005_000, 1_006_300, store)).toBe(false)
  })

  it('keeps conversations apart', () => {
    const store = shared()
    expect(claimDelivery('a', 1_000, 2_000, store)).toBe(true)
    expect(claimDelivery('b', 1_000, 2_100, store)).toBe(true)
  })

  it('never stays silent on a note it cannot trust', () => {
    const store = shared()
    store.setItem('cirqle:chat-delivered:conv', String(9_999_999)) // "in the future": a changed clock
    expect(claimDelivery('conv', 1_000, 2_000, store)).toBe(true)
    store.setItem('cirqle:chat-delivered:conv', 'nonsense')
    expect(claimDelivery('conv', 1_000, 2_000, store)).toBe(true)
  })

  it('with no shared storage every tab reports, as before', () => {
    expect(claimDelivery('conv', 1_000, 2_000, null)).toBe(true)
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(claimDelivery('conv', 1_000, 2_000, broken)).toBe(true)
  })

  it('spreads the tabs by less than a third of a second', () => {
    expect(deliveryJitterMs(() => 0)).toBe(0)
    expect(deliveryJitterMs(() => 0.999)).toBeLessThan(300)
  })
})

describe('the all-chats call reads only what is new', () => {
  const HOUR = 3600_000
  const T = Date.parse('2026-12-10T08:00:00Z')

  it('first time: the full week', () => {
    expect(deliveredSince('me', T, shared())).toBeUndefined()
  })

  it('after a success: from that moment, less a margin for clocks that differ', () => {
    const store = shared()
    noteDeliveredAll('me', T, undefined, store)
    expect(deliveredSince('me', T + HOUR, store)).toBe(new Date(T - DELIVERED_OVERLAP_MS).toISOString())
  })

  it('another person on the same browser starts from the full week', () => {
    const store = shared()
    noteDeliveredAll('me', T, undefined, store)
    expect(deliveredSince('someone-else', T + HOUR, store)).toBeUndefined()
  })

  it('reads the full week again every six hours, however often the short read ran in between', () => {
    const store = shared()
    noteDeliveredAll('me', T, undefined, store)                       // full
    const since = deliveredSince('me', T + 5 * HOUR, store)
    expect(since).toBeDefined()
    noteDeliveredAll('me', T + 5 * HOUR, since, store)                 // short: does not push the full read back
    expect(deliveredSince('me', T + FULL_READ_EVERY_MS, store)).toBeUndefined()
  })

  it('distrusts a note from the future, and works without storage', () => {
    const store = shared()
    noteDeliveredAll('me', T + 10 * HOUR, undefined, store)
    expect(deliveredSince('me', T, store)).toBeUndefined()
    expect(deliveredSince('me', T, null)).toBeUndefined()
    expect(() => noteDeliveredAll('me', T, undefined, null)).not.toThrow()
  })
})

describe('coming back to the tab', () => {
  it('a glance elsewhere asks nothing; a real absence catches up', () => {
    expect(needsDeliveryCatchUp(2_000)).toBe(false)
    expect(needsDeliveryCatchUp(SHORT_ABSENCE_MS - 1)).toBe(false)
    expect(needsDeliveryCatchUp(SHORT_ABSENCE_MS)).toBe(true)
    expect(needsDeliveryCatchUp(3600_000)).toBe(true)
  })
})
