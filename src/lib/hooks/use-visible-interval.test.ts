import { describe, expect, it } from 'vitest'
import { catchUpGapMs, shouldCatchUp, desktopAsleep } from './use-visible-interval'

describe('catchUpGapMs', () => {
  it('defaults to a third of the interval', () => {
    expect(catchUpGapMs(30_000)).toBe(10_000)
    expect(catchUpGapMs(90_000)).toBe(30_000)
  })

  it('caps the default at 60 s, so a slow poll still catches up within a minute', () => {
    expect(catchUpGapMs(300_000)).toBe(60_000)
    expect(catchUpGapMs(3_600_000)).toBe(60_000)
  })

  it("takes the caller's gap as given, uncapped", () => {
    expect(catchUpGapMs(300_000, 5_000)).toBe(5_000)
    expect(catchUpGapMs(30_000, 120_000)).toBe(120_000)
  })

  it('0 means "every return", as the hook behaved before', () => {
    expect(catchUpGapMs(300_000, 0)).toBe(0)
  })

  it('never returns a gap that would switch the catch-up off', () => {
    expect(catchUpGapMs(300_000, -1)).toBe(0)
    expect(catchUpGapMs(300_000, Number.NaN)).toBe(0)
    expect(catchUpGapMs(Number.NaN)).toBe(0)
  })
})

describe('shouldCatchUp', () => {
  const T = 1_700_000_000_000

  it('runs when the work has never run', () => {
    expect(shouldCatchUp(null, T, 60_000)).toBe(true)
  })

  it('skips a return sooner than the gap — the quick alt-tab', () => {
    expect(shouldCatchUp(T, T + 2_000, 60_000)).toBe(false)
    expect(shouldCatchUp(T, T + 59_999, 60_000)).toBe(false)
  })

  it('runs once the gap has passed', () => {
    expect(shouldCatchUp(T, T + 60_000, 60_000)).toBe(true)
    expect(shouldCatchUp(T, T + 600_000, 60_000)).toBe(true)
  })

  it('a gap of 0 runs on every return', () => {
    expect(shouldCatchUp(T, T, 0)).toBe(true)
  })

  it('runs rather than waits when the clock went backwards', () => {
    expect(shouldCatchUp(T, T - 5_000, 60_000)).toBe(true)
  })

  it('a burst of returns runs the work once', () => {
    const gap = catchUpGapMs(300_000)
    let lastRun: number | null = T
    let runs = 0
    for (const at of [T + 1_000, T + 3_000, T + 8_000, T + 20_000, T + 70_000, T + 71_000]) {
      if (shouldCatchUp(lastRun, at, gap)) { lastRun = at; runs++ }
    }
    expect(runs).toBe(1)
  })
})

describe('desktopAsleep', () => {
  it('is asleep when the screen is locked', () => {
    expect(desktopAsleep({ idleSeconds: 0, locked: true })).toBe(true)
  })
  it('is asleep after 15 minutes without input', () => {
    expect(desktopAsleep({ idleSeconds: 15 * 60, locked: false })).toBe(true)
    expect(desktopAsleep({ idleSeconds: 15 * 60 - 1, locked: false })).toBe(false)
  })
  it('counts a missing or broken answer as someone being there', () => {
    expect(desktopAsleep(null)).toBe(false)
    expect(desktopAsleep({ idleSeconds: 'x' })).toBe(false)
  })
})
