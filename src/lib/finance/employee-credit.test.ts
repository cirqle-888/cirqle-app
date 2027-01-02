import { describe, expect, it } from 'vitest'
import { balanceWords, creditEntryRefusal, summarizeEmployeeCredit, type CreditLine } from './employee-credit'

const line = (id: string, employeeId: string, kind: CreditLine['kind'], amountInr: number, date = '2027-01-01'): CreditLine =>
  ({ id, employeeId, kind, amountInr, date, notes: null })

describe('summarizeEmployeeCredit', () => {
  it('nets took against gave per person', () => {
    const [a] = summarizeEmployeeCredit([
      line('1', 'A', 'given', 10000),
      line('2', 'A', 'returned', 4000),
      line('3', 'A', 'paid_for_company', 4713.55),
      line('4', 'A', 'paid_back', 1000),
    ])
    expect(a.tookOpenInr).toBe(6000)
    expect(a.gaveOpenInr).toBe(3713.55)
    expect(a.balanceInr).toBe(2286.45)
  })

  it('goes negative when the company owes the person', () => {
    const [b] = summarizeEmployeeCredit([line('1', 'B', 'paid_for_company', 500)])
    expect(b.balanceInr).toBe(-500)
    expect(balanceWords(b.balanceInr)).toEqual({ text: 'Company owes ₹500', tone: 'owed' })
  })

  it('counts drawings and salary conversions as settling credit taken', () => {
    const [c] = summarizeEmployeeCredit([
      line('1', 'C', 'given', 50000), line('2', 'C', 'converted_salary', 20000), line('3', 'C', 'converted_drawings', 30000),
    ])
    expect(c.tookOpenInr).toBe(0)
    expect(balanceWords(c.balanceInr).tone).toBe('clear')
  })

  it('keeps people apart, biggest balance first, lines newest first', () => {
    const out = summarizeEmployeeCredit([
      line('1', 'X', 'given', 100, '2026-12-01'), line('2', 'Y', 'paid_for_company', 900), line('3', 'X', 'given', 50, '2026-12-05'),
    ])
    expect(out.map(s => s.employeeId)).toEqual(['Y', 'X'])
    expect(out[1].lines.map(l => l.id)).toEqual(['3', '1'])
  })

  it('skips an unknown kind instead of counting it', () => {
    const out = summarizeEmployeeCredit([line('1', 'Z', 'weird' as never, 100)])
    expect(out).toEqual([])
  })
})

describe('creditEntryRefusal', () => {
  const open = { tookOpenInr: 1000, gaveOpenInr: 300 }
  it('refuses zero and over-paying', () => {
    expect(creditEntryRefusal('given', 0, open)).toMatch(/above 0/)
    expect(creditEntryRefusal('paid_back', 301, open)).toMatch(/only ₹300/)
    expect(creditEntryRefusal('returned', 1001, open)).toMatch(/only ₹1,000/)
    expect(creditEntryRefusal('paid_back', 10, { tookOpenInr: 0, gaveOpenInr: 0 })).toMatch(/nothing/)
  })
  it('allows the rest', () => {
    expect(creditEntryRefusal('paid_back', 300, open)).toBeNull()
    expect(creditEntryRefusal('paid_for_company', 99999, open)).toBeNull()
    expect(creditEntryRefusal('given', 5, open)).toBeNull()
  })
})
