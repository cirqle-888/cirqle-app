import { describe, expect, it } from 'vitest'
import { generateSelectionRefusal, manualInvoiceRefusal, paymentExcess, previousBalanceFrom, selectionCurrencies, selectionTotal, taskBillAmount } from './form-checks'

const usd = { id: 't-11', currency: 'USD', billing_amount: 200, billing_amount_inr: 16700 }
const inr = { id: 't-12', currency: 'INR', billing_amount: 3000, billing_amount_inr: 3000 }
const legacy = { id: 't-1', currency: null, billing_amount: null, billing_amount_inr: 6000 }

describe('Generate from tasks: what may go on one invoice', () => {
  it('bills a task in its own currency, and a legacy row at its rupee amount', () => {
    expect(taskBillAmount(usd)).toBe(200)
    expect(taskBillAmount(legacy)).toBe(6000)
    expect(taskBillAmount({ id: 'x' })).toBe(0)
  })

  it('reads a task with no currency as rupees', () => {
    expect(selectionCurrencies([legacy, inr])).toEqual(['INR'])
    expect(selectionCurrencies([usd, inr, usd])).toEqual(['USD', 'INR'])
  })

  it('totals tasks of one currency in that currency', () => {
    expect(selectionTotal([inr, legacy])).toEqual({ currency: 'INR', total: 9000 })
    expect(selectionTotal([usd])).toEqual({ currency: 'USD', total: 200 })
  })

  it('gives no single total for tasks in two currencies', () => {
    // The screen used to show ₹3,200.00 here: 200 dollars added to 3,000 rupees.
    expect(selectionTotal([usd, inr])).toBeNull()
    expect(selectionTotal([])).toBeNull()
  })

  it('refuses to put two currencies on one invoice and names them', () => {
    const why = generateSelectionRefusal([usd, inr])
    expect(why).toContain('USD and INR')
    expect(why).toContain('one currency')
  })

  it('lets one currency through and still asks for at least one task', () => {
    expect(generateSelectionRefusal([usd])).toBeNull()
    expect(generateSelectionRefusal([inr, legacy])).toBeNull()
    expect(generateSelectionRefusal([])).toBe('No tasks selected')
  })
})

describe('the manual invoice form', () => {
  it('refuses a row with a price and no description, naming the row', () => {
    const why = manualInvoiceRefusal([{ description: 'Logo refresh', unit_price: 5000 }, { description: '   ', unit_price: 2000 }])
    expect(why).toContain('Line 2')
  })

  it('lets through rows that are described, and blank rows', () => {
    expect(manualInvoiceRefusal([{ description: 'Logo refresh', unit_price: 5000 }, { description: '', unit_price: 0 }])).toBeNull()
    expect(manualInvoiceRefusal([{ description: 'Free revision', unit_price: 0 }])).toBeNull()
    expect(manualInvoiceRefusal([])).toBeNull()
  })
})

describe('a payment larger than what is owed', () => {
  it('is the amount above the balance', () => {
    expect(paymentExcess(25000, 250000)).toBe(225000)
    expect(paymentExcess(500, 503.02)).toBe(3.02)
  })

  it('is nothing for a payment up to the balance', () => {
    expect(paymentExcess(25000, 25000)).toBe(0)
    expect(paymentExcess(25000, 1000)).toBe(0)
    expect(paymentExcess(25000, 25000.004)).toBe(0)
  })

  it('counts the whole payment on an invoice that owes nothing', () => {
    expect(paymentExcess(0, 1000)).toBe(1000)
    expect(paymentExcess(-50, 1000)).toBe(1000)
  })
})

describe('previous balance from the client\'s other open invoices', () => {
  const open = [
    { total_amount: 25000, paid_amount: 0, currency: 'INR' },
    { total_amount: 40000, paid_amount: 15000, currency: 'INR' },
    { total_amount: 500, paid_amount: 0, currency: 'USD' },
    { total_amount: 12000, paid_amount: 12000, currency: 'INR' },
  ]

  it('adds what is owed in the invoice\'s own currency', () => {
    expect(previousBalanceFrom(open, 'INR')).toEqual({ pending: 50000, count: 2, skipped: 1 })
  })

  it('never adds rupees to a dollar invoice at face value', () => {
    expect(previousBalanceFrom(open, 'USD')).toEqual({ pending: 500, count: 1, skipped: 2 })
  })

  it('reads a blank currency as rupees and skips what is settled', () => {
    expect(previousBalanceFrom([{ total_amount: 100, paid_amount: 40 }, { total_amount: 50, paid_amount: 60 }], null))
      .toEqual({ pending: 60, count: 1, skipped: 0 })
  })

  it('is nothing for no rows', () => {
    expect(previousBalanceFrom([], 'INR')).toEqual({ pending: 0, count: 0, skipped: 0 })
  })
})
