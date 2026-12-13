import { describe, expect, it } from 'vitest'
import { computeInvoiceTotals, deriveInvoiceStatus, openBalance } from './totals'

describe('computeInvoiceTotals', () => {
  it('includes rebilled expense lines in the subtotal', () => {
    const t = computeInvoiceTotals({ lineTotals: [15000, 6000], expenseAmounts: [3000] })
    expect(t).toEqual({ subtotal: 24000, tax_amount: 0, total_amount: 24000 })
  })

  it('recomputes tax from the rate and rounds to paise', () => {
    const t = computeInvoiceTotals({ lineTotals: [1000.33], expenseAmounts: [], taxRate: 18, taxAmount: 999 })
    expect(t.tax_amount).toBe(180.06)
    expect(t.total_amount).toBe(1180.39)
  })

  it('keeps a fixed tax amount when no rate is set, applies discount and previous balance, never below 0', () => {
    expect(computeInvoiceTotals({ lineTotals: [10000], expenseAmounts: [], taxAmount: 500, discount: 1000, previousBalance: 200 }).total_amount).toBe(9700)
    expect(computeInvoiceTotals({ lineTotals: [100], expenseAmounts: [], discount: 500 }).total_amount).toBe(0)
  })
})

describe('deriveInvoiceStatus', () => {
  it('moves a paid invoice back to partial when a line is added after payment', () => {
    expect(deriveInvoiceStatus('paid', 12000, 10000)).toBe('partial')
  })
  it('marks a partial invoice paid when its total drops to what was paid', () => {
    expect(deriveInvoiceStatus('partial', 6000, 6000)).toBe('paid')
  })
  it('leaves draft, reviewed, cancelled and bad debt alone', () => {
    for (const s of ['draft', 'reviewed', 'cancelled', 'bad_debt']) expect(deriveInvoiceStatus(s, 100, 100)).toBe(s)
  })
  it('keeps sent / overdue when nothing is paid', () => {
    expect(deriveInvoiceStatus('overdue', 100, 0)).toBe('overdue')
    expect(deriveInvoiceStatus('sent', 100, 0)).toBe('sent')
  })
})

describe('openBalance', () => {
  it('is the exact balance in the invoice currency', () => {
    expect(openBalance(650, 0)).toBe(650)
    expect(openBalance(1234.4, 0)).toBe(1234.4)
    expect(openBalance(100, 120)).toBe(0)
  })
})
