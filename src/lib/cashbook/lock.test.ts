import { describe, expect, it } from 'vitest'
import { lockedMonthsIn, yearsOf } from './lock'

describe('lockedMonthsIn', () => {
  const locks = [{ month: 11, year: 2026 }, { month: 1, year: 2027 }]

  it('finds the locked months a set of dates falls in', () => {
    expect(lockedMonthsIn(['2026-11-20', '2026-12-01', '2027-01-31'], locks)).toEqual(['2026-11', '2027-01'])
  })

  it('an edit is checked on both the old and the new date', () => {
    // moving an entry out of a locked month is refused too
    expect(lockedMonthsIn(['2026-11-30', '2026-12-02'], locks)).toEqual(['2026-11'])
  })

  it('ignores open months, blanks and bad dates', () => {
    expect(lockedMonthsIn(['2026-10-05', null, undefined, '', 'nope'], locks)).toEqual([])
  })
})

describe('yearsOf', () => {
  it('lists each year once', () => {
    expect(yearsOf(['2026-11-01', '2026-12-01', '2027-01-01', null]).sort()).toEqual([2026, 2027])
  })
})
