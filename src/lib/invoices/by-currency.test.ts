import { describe, expect, it } from 'vitest'
import { discountEntryCurrency, joinCurrencyTotals, totalsByCurrency } from './by-currency'

const rows = [
  { amount: 1000, invoice: { currency: 'INR' }, client: { default_currency: 'INR' } },
  { amount: 50, invoice: { currency: 'USD' }, client: { default_currency: 'USD' } },
  { amount: 250.5, invoice: { currency: 'INR' }, client: { default_currency: 'INR' } },
]
const fmt = (n: number, c: string) => `${c} ${n.toFixed(2)}`

describe('totalsByCurrency', () => {
  it('keeps each currency apart', () => {
    // The screen used to print "₹1,300.50": the dollars added to the rupees.
    expect(totalsByCurrency(rows, r => r.amount, discountEntryCurrency)).toEqual([
      { currency: 'INR', total: 1250.5 },
      { currency: 'USD', total: 50 },
    ])
  })

  it('reads a blank currency as INR and a blank amount as nothing', () => {
    expect(totalsByCurrency([{ a: 10, c: null }, { a: null, c: '' }, { a: 5, c: 'inr' }], r => r.a, r => r.c))
      .toEqual([{ currency: 'INR', total: 15 }])
  })

  it('is empty for no rows', () => {
    expect(totalsByCurrency([], () => 1, () => 'INR')).toEqual([])
  })

  it('does not carry float dust', () => {
    expect(totalsByCurrency([{ a: 0.1 }, { a: 0.2 }], r => r.a, () => 'INR')).toEqual([{ currency: 'INR', total: 0.3 }])
  })
})

describe('joinCurrencyTotals', () => {
  it('writes each total with its own sign', () => {
    expect(joinCurrencyTotals(totalsByCurrency(rows, r => r.amount, discountEntryCurrency), fmt, fmt(0, 'INR')))
      .toBe('INR 1250.50 + USD 50.00')
  })

  it('falls back to the zero text', () => {
    expect(joinCurrencyTotals([], fmt, 'INR 0.00')).toBe('INR 0.00')
  })
})

describe('discountEntryCurrency', () => {
  it('is the invoice currency, not the client default', () => {
    // A dollar invoice for a client whose default is rupees.
    expect(discountEntryCurrency({ invoice: { currency: 'USD' }, client: { default_currency: 'INR' } })).toBe('USD')
  })

  it('falls back to the client default, then INR', () => {
    expect(discountEntryCurrency({ invoice: null, client: { default_currency: 'AED' } })).toBe('AED')
    expect(discountEntryCurrency({})).toBe('INR')
  })
})
