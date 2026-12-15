import { describe, expect, it } from 'vitest'
import {
  amountMatches, bankHint, cleanRemarks, dayGap, findExisting, guessExpenseCode, invalidReason, matchWindow, planFinanceItem,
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
    expect(guessExpenseCode('Ipad Mini 13/24 Charge Surcharge')).toBe('opex.bank_fees')
    expect(guessExpenseCode('Cirqle Workspace')).toBe('opex.software')
    expect(guessExpenseCode('something for the office')).toBeNull()
  })
  it('reads a bank name', () => {
    expect(bankHint('paid from GIGA account')).toBe('hdfc')
    expect(bankHint('kotak')).toBe('kotak')
    expect(bankHint('cred')).toBeNull()
  })
  it('counts days and windows across a month end', () => {
    expect(dayGap('2026-10-30', '2026-11-02')).toBe(3)
    expect(matchWindow('credit_to_cirqle', '2026-11-01')).toEqual({ from: '2026-10-25', to: '2026-11-08' })
    expect(matchWindow('paid_for_cirqle', '2026-05-12')).toEqual({ from: '2026-05-09', to: '2026-07-11' })
  })
})

describe('findExisting', () => {
  const given = item({ kind: 'cirqle_paid_for_me', date: '2026-10-23', amount: 2788.62 })
  const plan = planFinanceItem(given)
  it('takes the nearest unclaimed entry of the same amount and direction', () => {
    const hit = findExisting(given, plan, [
      { id: 'far', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-18' },
      { id: 'near', type: 'outflow', amount_inr: '2788.62', entry_date: '2026-10-23' },
      { id: 'taken', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-23', claimed: true },
    ])
    expect(hit?.id).toBe('near')
  })
  it('ignores other amounts, directions and dates more than a week off', () => {
    expect(findExisting(given, plan, [
      { id: 'a', type: 'outflow', amount_inr: 2788.6, entry_date: '2026-10-23' },
      { id: 'b', type: 'inflow', amount_inr: 2788.62, entry_date: '2026-10-23' },
      { id: 'c', type: 'outflow', amount_inr: 2788.62, entry_date: '2026-10-31' },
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
  it('a fronted cost finds the expense booked weeks later, when Cirqle paid him back', () => {
    // Real case: "Cirqle claude" on One Card 12 May; the cash book has
    // "Paid to One Card … Claude" from Kotak on 10 Jun.
    const cost = item({ amount: 2276.22, date: '2026-05-12', remarks: 'Cirqle claude' })
    const hit = findExisting(cost, planFinanceItem(cost), [
      { id: 'claude', type: 'outflow', amount_inr: 2276.22, entry_date: '2026-06-10', account_code: 'opex.software' },
    ])
    expect(hit?.id).toBe('claude')
  })
  it('the card payment for that cost may point at the same expense (another kind)', () => {
    const paid = item({ kind: 'cirqle_paid_for_me', amount: 2276.22, date: '2026-06-10', method: 'Cirqle' })
    expect(findExisting(paid, planFinanceItem(paid), [
      { id: 'claude', type: 'outflow', amount_inr: 2276.22, entry_date: '2026-06-10', account_code: 'opex.software' },
    ])?.id).toBe('claude')
  })
  it('an instalment matches a bill up to 5% above its rows', () => {
    expect(amountMatches(2579.12, 2647.3, true)).toBe(true)
    expect(amountMatches(2579.12, 2647.3, false)).toBe(false)
    expect(amountMatches(2579.12, 2800, true)).toBe(false)
  })
})
