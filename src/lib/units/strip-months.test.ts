import { describe, expect, it } from 'vitest'
import { cleanMonthRuns, coversWholeMonths, monthRunsLabel, monthRunsOfWindows } from './strip-months'

describe('monthRunsOfWindows', () => {
  it('no filter is no runs', () => {
    expect(monthRunsOfWindows(null)).toBeNull()
    expect(monthRunsOfWindows([])).toBeNull()
  })
  it('a day is its month', () => {
    expect(monthRunsOfWindows([{ from: '2027-01-01', to: '2027-01-01' }])).toEqual([{ from: '2027-01', to: '2027-01' }])
  })
  it('a week across new year is both months, as one run', () => {
    expect(monthRunsOfWindows([{ from: '2026-12-28', to: '2027-01-03' }])).toEqual([{ from: '2026-12', to: '2027-01' }])
  })
  it('months with a gap stay apart, neighbours join', () => {
    expect(monthRunsOfWindows([
      { from: '2026-12-01', to: '2026-12-31' },
      { from: '2026-10-01', to: '2026-10-31' },
      { from: '2027-01-01', to: '2027-01-31' },
    ])).toEqual([{ from: '2026-10', to: '2026-10' }, { from: '2026-12', to: '2027-01' }])
  })
  it('drops windows that are not dates', () => {
    expect(monthRunsOfWindows([{ from: 'x', to: '2027-01-31' }])).toBeNull()
  })
})

describe('coversWholeMonths', () => {
  it('whole months', () => {
    expect(coversWholeMonths([{ from: '2026-12-01', to: '2026-12-31' }])).toBe(true)
    expect(coversWholeMonths([{ from: '2028-02-01', to: '2028-02-29' }])).toBe(true)
    expect(coversWholeMonths(null)).toBe(true)
  })
  it('part of a month', () => {
    expect(coversWholeMonths([{ from: '2026-12-26', to: '2027-01-01' }])).toBe(false)
    expect(coversWholeMonths([{ from: '2027-02-01', to: '2027-02-27' }])).toBe(false)
  })
})

describe('cleanMonthRuns', () => {
  it('accepts good runs, sorted', () => {
    expect(cleanMonthRuns([{ from: '2026-12', to: '2027-01' }, { from: '2026-10', to: '2026-10' }]))
      .toEqual([{ from: '2026-10', to: '2026-10' }, { from: '2026-12', to: '2027-01' }])
  })
  it('refuses anything else', () => {
    expect(cleanMonthRuns(null)).toBeNull()
    expect(cleanMonthRuns([])).toBeNull()
    expect(cleanMonthRuns([{ from: '2027-13', to: '2027-13' }])).toBeNull()
    expect(cleanMonthRuns([{ from: '2027-02', to: '2027-01' }])).toBeNull()
    expect(cleanMonthRuns([{ from: '2000-01', to: '2027-01' }])).toBeNull()
    expect(cleanMonthRuns([{ from: "2027-01'; drop", to: '2027-01' }])).toBeNull()
  })
})

describe('monthRunsLabel', () => {
  it('reads like a person would say it', () => {
    expect(monthRunsLabel(null)).toBe('All time')
    expect(monthRunsLabel([{ from: '2027-01', to: '2027-01' }])).toBe('January 2027')
    expect(monthRunsLabel([{ from: '2026-10', to: '2026-12' }])).toBe('Oct – Dec 2026')
    expect(monthRunsLabel([{ from: '2026-11', to: '2027-01' }])).toBe('Nov 2026 – Jan 2027')
    expect(monthRunsLabel([{ from: '2026-10', to: '2026-10' }, { from: '2026-12', to: '2026-12' }])).toBe('Oct 2026, Dec 2026')
  })
})
