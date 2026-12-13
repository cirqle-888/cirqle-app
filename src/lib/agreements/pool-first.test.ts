import { describe, it, expect } from 'vitest'
import { applyAgreementsFromPool, type PoolShareRow } from './resolve-earning'

const contrib = (scorePercentage: number, normalEarning: number): PoolShareRow => ({
  scorePercentage, normalEarning,
  resolved: { earnings_inr: normalEarning, earning_source: 'contribution', agreement_id: null },
})
const agreement = (scorePercentage: number, normalEarning: number, agreed: number): PoolShareRow => ({
  scorePercentage, normalEarning,
  resolved: { earnings_inr: agreed, earning_source: 'agreement', agreement_id: 'a1' },
})

describe('agreement pay comes out of the pool first', () => {
  it('pool 1,000: agreement 100, the other contributor gets the remaining 900', () => {
    expect(applyAgreementsFromPool([agreement(50, 500, 100), contrib(50, 500)], 1000)).toEqual([100, 900])
  })

  it('splits what is left among the others by their shares, keeping their rating', () => {
    // B 30% at rating 100 (normal 300), C 20% at rating 50 (normal 100)
    const out = applyAgreementsFromPool([agreement(50, 500, 200), contrib(30, 300), contrib(20, 100)], 1000)
    expect(out).toEqual([200, 480, 160])
    expect(out.reduce((s, v) => s + v, 0)).toBeLessThanOrEqual(1000)
  })

  it('an agreement above the pool is cut to the pool and nobody else is paid', () => {
    expect(applyAgreementsFromPool([agreement(50, 250, 1000), contrib(50, 250)], 500)).toEqual([500, 0])
  })

  it('without an agreement nothing changes', () => {
    expect(applyAgreementsFromPool([contrib(60, 600), contrib(40, 400)], 1000)).toEqual([600, 400])
  })

  it('agreement holder alone: the rest of the pool stays with the company', () => {
    expect(applyAgreementsFromPool([agreement(100, 1000, 100)], 1000)).toEqual([100])
  })
})
