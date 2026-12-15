import { describe, expect, it } from 'vitest'
import {
  bankHint, cleanRemarks, dayGap, findExisting, guessExpenseCode, invalidReason, matchWindow, planFinanceItem,
  CREDIT_GIVEN_CODE, CREDIT_RETURN_CODE, type FinanceItem,
} from './plan'

const item = (over: Partial<FinanceItem> = {}): FinanceItem => ({
  id: 'tx-1', kind: 'paid_for_cirqle', date: '2026-10-08', amount: 1760.2, remarks: 'Domain renewal (Cirqle)', method: 'ICICI', ...over,
})

describe('invalidReason', () => {
  it('accepts a good item', () => expect(invalidReason(item())).toBeNull())
  it('refuses a bad date, kind or amount', () => {
    expect(invalidReason(item({ date: '2026-02-30' }))).toMatch(/Date/)
    expect(invalidReason(item({ kind: 'salary' as never }))).toMatch(/kind/)
    expect(invalidReason(item({ amount: 0 }))).toMatch(/Amount/)
    expect(invalidReason(item({ id: '' }))).toMatch(/id/)
  })
})

describe('planFinanceItem', () => {
  it('a Cirqle cost paid personally is an expense with no bank, settling his credit', () => {
    const p = planFinanceItem(item())
    expect(p.entry).toMatchObject({ type: 'outflow', accountCode: 'opex.software', usesBank: false, description: 'Domain renewal' })
    expect(p.entry.paidVia).toBe('Farooq (personal) · ICICI')
    expect(p.credit.direction).toBe('returned')
  })
  it('Cirqle paying for him is a Credit Given from a bank', () => {
    const p = planFinanceItem(item({ kind: 'cirqle_paid_for_me', remarks: 'ICICI bill via HDFC', method: 'Cirqle', category: 'ICICI' }))
    expect(p.entry).toMatchObject({ type: 'outflow', accountCode: CREDIT_GIVEN_CODE, usesBank: true, bankHint: 'hdfc', ownerOnEntry: true })
    expect(p.credit.direction).toBe('given')
  })
  it('his money into Cirqle is a Credit Return inflow', () => {
    const p = planFinanceItem(item({ kind: 'credit_to_cirqle', remarks: 'Cirqle fund', method: 'Fi', amount: 50000 }))
    expect(p.entry).toMatchObject({ type: 'inflow', accountCode: CREDIT_RETURN_CODE, usesBank: true })
    expect(p.entry.description).toBe('Money from Farooq from Fi — fund')
    expect(p.credit.direction).toBe('returned')
  })
})

describe('helpers', () => {
  it('cleans the finance tags out of remarks', () => {
    expect(cleanRemarks('Claude Pro (Cirqle) [Work]')).toBe('Claude Pro')
    expect(cleanRemarks('Cirqle: Figma')).toBe('Figma')
  })
  it('guesses only when the words say so', () => {
    expect(guessExpenseCode('Ipad 20/24 EMI')).toBe('opex.equipment')
    expect(guessExpenseCode('Airtel recharge CQID003')).toBe('opex.utilities')
    expect(guessExpenseCode('Meta ads top up')).toBe('cogs.ad_spend')
    expect(guessExpenseCode('something for the office')).toBeNull()
  })
  it('reads a bank name', () => {
    expect(bankHint('paid from GIGA account')).toBe('hdfc')
    expect(bankHint('kotak')).toBe('kotak')
    expect(bankHint('cred')).toBeNull()
  })
  it('counts days and windows across a month end', () => {
    expect(dayGap('2026-10-30', '2026-11-02')).toBe(3)
    expect(matchWindow('2026-11-01')).toEqual({ from: '2026-10-29', to: '2026-11-04' })
  })
})

describe('findExisting', () => {
  const given = item({ kind: 'cirqle_paid_for_me', date: '2026-10-23', amount: 2788.62 })
  const plan = planFinanceItem(given)
  it('takes the nearest unclaimed entry of the same amount and direction', () => {
    const hit = findExisting(given, plan, [
      { id: 'far', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-20' },
      { id: 'near', type: 'outflow', amount_inr: '2788.62', entry_date: '2026-10-23' },
      { id: 'taken', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-23', claimed: true },
    ])
    expect(hit?.id).toBe('near')
  })
  it('ignores other amounts, directions and dates outside three days', () => {
    expect(findExisting(given, plan, [
      { id: 'a', type: 'outflow', amount_inr: 2788.6, entry_date: '2026-10-23' },
      { id: 'b', type: 'inflow', amount_inr: 2788.62, entry_date: '2026-10-23' },
      { id: 'c', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-27' },
    ])).toBeNull()
  })
  it('a personally paid cost matches an ordinary expense, never a credit entry', () => {
    const cost = item({ amount: 2614.57, date: '2026-10-13', remarks: 'Ipad 20/24 (Cirqle)' })
    const p = planFinanceItem(cost)
    expect(findExisting(cost, p, [
      { id: 'credit', type: 'outflow', amount_inr: 2614.57, entry_date: '2026-10-13', account_code: 'financial.credit_given' },
    ])).toBeNull()
    expect(findExisting(cost, p, [
      { id: 'expense', type: 'outflow', amount_inr: 2614.57, entry_date: '2026-10-13', account_code: 'cogs.purchases' },
    ])?.id).toBe('expense')
  })
})
