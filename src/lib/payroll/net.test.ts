import { describe, it, expect } from 'vitest'
import { computeNet, payrollRowNet, advanceRoom } from './net'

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

describe('advanceRoom', () => {
  it('is what a new payslip pays before advances', () => {
    expect(advanceRoom({ base: 30000, commission: 2000, other: 5000 })).toBe(27000)
    expect(advanceRoom({ base: 30000 })).toBe(30000)
    expect(advanceRoom({ commission: 1234.56 })).toBe(1234.56)
  })
  it('is never below 0 and treats missing figures as 0', () => {
    expect(advanceRoom({})).toBe(0)
    expect(advanceRoom({ base: 1000, other: 4000 })).toBe(0)
    expect(advanceRoom({ base: null, commission: undefined, other: null })).toBe(0)
  })
  it('a deduction up to the room leaves a net of 0 or more before the clamp', () => {
    const p = { base: 9000, commission: 500.5, other: 250.25 }
    const room = advanceRoom(p)
    expect(room).toBe(9250.25)
    expect(computeNet({ ...p, advances: room })).toBe(0)
  })
})
