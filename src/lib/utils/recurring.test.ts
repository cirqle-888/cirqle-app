import { describe, expect, it } from 'vitest'
import { getNextOccurrence } from './recurring'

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
