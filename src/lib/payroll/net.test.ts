import { describe, it, expect } from 'vitest'
import { computeNet, payrollRowNet } from './net'

describe('computeNet', () => {
  it('adds every component, bonus included', () => {
    expect(computeNet({ base: 20000, commission: 5000, bonus: 2000 })).toBe(27000)
    expect(computeNet({ base: 100, commission: 50, bonus: 10, ownership: 20, adjustment: -30, advances: 40, other: 5 })).toBe(105)
  })
  it('treats missing and null as 0 and never goes below 0', () => {
    expect(computeNet({})).toBe(0)
    expect(computeNet({ commission: null, adjustment: -500 })).toBe(0)
  })
})

describe('payrollRowNet', () => {
  const row = { base_salary: 20000, commission_earned: 4000, bonus: 2000, ownership_earned: 300, adjustment_earned: -100, advances_deducted: 500, other_deductions: 0 }
  it('uses the stored columns', () => {
    expect(payrollRowNet(row)).toBe(25700)
  })
  it('puts live figures in place of stored ones', () => {
    expect(payrollRowNet(row, { commission: 5000 })).toBe(26700)
    expect(payrollRowNet(row, { commission: 0, ownership: 0, adjustment: 0 })).toBe(21500)
  })
})
