import { describe, it, expect } from 'vitest'
import { computeNet, payrollRowNet, advanceRoom, draftPayslip } from './net'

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

describe('draftPayslip: what Generate writes, and what the card shows before it', () => {
  it('with no advance pending it is base + commission + ownership', () => {
    expect(draftPayslip({ base: 15000, commission: 500, ownership: 2000, pendingAdvances: 0 }))
      .toEqual({ advances: 0, advancesLeft: 0, net: 17500 })
  })

  it('takes a pending advance off the net', () => {
    expect(draftPayslip({ base: 20000, commission: 1200, pendingAdvances: 2000 }))
      .toEqual({ advances: 2000, advancesLeft: 0, net: 19200 })
  })

  it('an advance as large as the pay leaves a net of 0: the card must not promise the base salary', () => {
    // The Overview card showed "Net payable ₹12,000" here and Generate then wrote ₹0.
    expect(draftPayslip({ base: 12000, commission: 0, pendingAdvances: 12000 }))
      .toEqual({ advances: 12000, advancesLeft: 0, net: 0 })
  })

  it('never takes more than the payslip pays before advances; the rest stays pending', () => {
    expect(draftPayslip({ base: 12000, commission: 0, pendingAdvances: 15000.5 }))
      .toEqual({ advances: 12000, advancesLeft: 3000.5, net: 0 })
  })

  it('ownership is paid on top: it is not used to recover an advance', () => {
    // advanceRoom leaves ownership out on purpose (it can change until the payslip is paid).
    expect(draftPayslip({ base: 10000, commission: 0, ownership: 2000, pendingAdvances: 50000 }))
      .toEqual({ advances: 10000, advancesLeft: 40000, net: 2000 })
  })

  it('a missing or negative pending figure takes nothing off', () => {
    expect(draftPayslip({ base: 10000, commission: 0, pendingAdvances: null })).toMatchObject({ advances: 0, net: 10000 })
    expect(draftPayslip({ base: 10000, commission: 0, pendingAdvances: -500 })).toMatchObject({ advances: 0, advancesLeft: 0, net: 10000 })
  })

  it('agrees with advanceRoom and computeNet, the two rules it is made of', () => {
    const p = { base: 9000, commission: 500.5, ownership: 120, pendingAdvances: 4000.25 }
    const d = draftPayslip(p)
    expect(d.advances).toBe(Math.min(p.pendingAdvances, advanceRoom(p)))
    expect(d.net).toBe(computeNet({ ...p, advances: d.advances }))
  })
})
