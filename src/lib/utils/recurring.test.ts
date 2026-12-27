import { describe, expect, it } from 'vitest'
import { getNextOccurrence, isRecurringInterval, RECURRING_INTERVAL_VALUES } from './recurring'

describe('getNextOccurrence monthly', () => {
  it('clamps to the last day instead of skipping a short month', () => {
    expect(getNextOccurrence('2026-08-31', 'monthly')).toBe('2026-09-30')
    expect(getNextOccurrence('2027-01-31', 'monthly')).toBe('2027-02-28')
    expect(getNextOccurrence('2026-12-15', 'monthly')).toBe('2027-01-15')
  })

  it('returns to the anchor day after a short month', () => {
    expect(getNextOccurrence('2026-09-30', 'monthly', 31)).toBe('2026-10-31')
    expect(getNextOccurrence('2027-02-28', 'monthly', 30)).toBe('2027-03-30')
  })
})

describe('getNextOccurrence, the other intervals', () => {
  it('steps a day, a week and two weeks, across month and year ends', () => {
    expect(getNextOccurrence('2026-12-31', 'daily')).toBe('2027-01-01')
    expect(getNextOccurrence('2026-12-28', 'weekly')).toBe('2027-01-04')
    expect(getNextOccurrence('2026-02-20', 'biweekly')).toBe('2026-03-06')
  })

  it('always moves forward for every interval it knows', () => {
    for (const interval of RECURRING_INTERVAL_VALUES) {
      expect(getNextOccurrence('2026-12-20', interval) > '2026-12-20').toBe(true)
    }
  })

  it('refuses an interval it does not know instead of handing the same date back', () => {
    expect(() => getNextOccurrence('2026-12-20', 'quarterly')).toThrow('Unknown repeat interval "quarterly"')
    expect(() => getNextOccurrence('2026-12-20', 'Monthly')).toThrow()
    expect(() => getNextOccurrence('2026-12-20', '')).toThrow()
  })
})

describe('isRecurringInterval', () => {
  it('knows the four intervals the form offers, exactly as stored', () => {
    for (const interval of ['daily', 'weekly', 'biweekly', 'monthly']) expect(isRecurringInterval(interval)).toBe(true)
    for (const other of ['quarterly', 'yearly', 'Monthly', ' monthly', '', null, undefined, 7]) expect(isRecurringInterval(other)).toBe(false)
  })
})
