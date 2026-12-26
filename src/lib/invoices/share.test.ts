import { describe, expect, it } from 'vitest'
import { buildInvoiceShareText, reminderAmount, whatsappShareUrl } from './share'

const base = {
  invoiceNumber: 'INV-2612-903', clientName: 'Gamma Studio', companyName: 'Made-up Works',
  dueDate: '2027-01-10', showAmounts: true, link: 'https://app.example.test/i/tok',
}

describe('the WhatsApp text for one invoice', () => {
  it('states a rupee invoice in whole rupees, as before', () => {
    const text = buildInvoiceShareText({ ...base, amount: 25000 })
    expect(text).toContain('Amount: *₹25,000*')
    expect(buildInvoiceShareText({ ...base, amount: 25000, currency: 'INR' })).toBe(text)
  })

  it('states a foreign invoice in its own currency, never as rupees', () => {
    const text = buildInvoiceShareText({ ...base, amount: 500, currency: 'USD' })
    expect(text).toContain('Amount: *$500.00*')
    expect(text).not.toContain('₹')
  })

  it('keeps the cents of a foreign amount and names a currency that has no sign', () => {
    expect(buildInvoiceShareText({ ...base, amount: 1234.5, currency: 'AED' })).toContain('Amount: *AED 1,234.50*')
    expect(buildInvoiceShareText({ ...base, amount: 99.99, currency: 'eur' })).toContain('Amount: *€99.99*')
  })

  it('leaves the amount out for someone who may not see amounts', () => {
    const text = buildInvoiceShareText({ ...base, amount: 500, currency: 'USD', showAmounts: false })
    expect(text).not.toContain('Amount')
    expect(text).toContain('INV-2612-903')
  })

  it('builds the wa.me link with an Indian prefix for a ten-digit number', () => {
    expect(whatsappShareUrl('hi', '90000 00901')).toBe('https://wa.me/919000000901?text=hi')
    expect(whatsappShareUrl('hi', null)).toBe('https://wa.me/?text=hi')
  })
})

describe('the amount a payment reminder asks for', () => {
  it('is the open balance in the invoice\'s own currency', () => {
    // 500 dollars open, worth 41,750 rupees: the client is asked for dollars.
    const r = reminderAmount({ currency: 'USD', outstanding: 41750, outstandingCcy: 500 })
    expect(r).toEqual({ amount: 500, currency: 'USD' })
    expect(buildInvoiceShareText({ ...base, ...r })).toContain('Amount: *$500.00*')
  })

  it('is unchanged for a rupee invoice', () => {
    const r = reminderAmount({ currency: 'INR', outstanding: 25000, outstandingCcy: 25000 })
    expect(buildInvoiceShareText({ ...base, ...r })).toContain('Amount: *₹25,000*')
  })

  it('falls back to the rupee figure when the invoice-currency balance is not known', () => {
    expect(reminderAmount({ currency: 'USD', outstanding: 41750, outstandingCcy: null })).toEqual({ amount: 41750, currency: 'INR' })
    expect(reminderAmount({ currency: 'USD' })).toEqual({ amount: null, currency: 'INR' })
  })
})
