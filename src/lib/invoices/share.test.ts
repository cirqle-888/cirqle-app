import { describe, expect, it } from 'vitest'
import { buildInvoiceShareText, reminderAmount, whatsappShareUrl, whatsappNumber, buildBankDetailsText, bankDetailsFromSettings, hasBankDetails } from './share'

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

describe('the WhatsApp bank details message', () => {
  const bank = bankDetailsFromSettings({
    bank_holder: 'Made-up Works', bank_name: 'Sample Bank', bank_account: ' 000011112222 ',
    bank_ifsc: 'SMPL0000001', bank_upi: 'sample@upi',
  })

  it('reads the details from Settings, trimmed', () => {
    expect(bank.account).toBe('000011112222')
    expect(hasBankDetails(bank)).toBe(true)
    expect(hasBankDetails(bankDetailsFromSettings({ bank_holder: 'Only a name' }))).toBe(false)
  })

  it('names the invoice and the amount due, with every detail unbolded for copying', () => {
    const text = buildBankDetailsText({ bank, companyName: 'Made-up Works', clientName: 'Gamma Studio', invoiceNumber: 'INV-2612-903', amount: 25000 })
    expect(text).toContain('Hi Gamma Studio,')
    expect(text).toContain('Invoice: *INV-2612-903*')
    expect(text).toContain('Amount due: *₹25,000*')
    expect(text).toContain('A/C No: 000011112222')
    expect(text).toContain('IFSC: SMPL0000001')
    expect(text).toContain('UPI: sample@upi')
    expect(text).toContain('Bank: Sample Bank')
  })

  it('is just the details when no invoice or client is given', () => {
    const text = buildBankDetailsText({ bank, companyName: 'Made-up Works' })
    expect(text.startsWith('Payment details for *Made-up Works*:')).toBe(true)
    expect(text).not.toContain('Invoice')
    expect(text).not.toContain('Amount')
    expect(text).not.toMatch(/\n\n\n/)
  })

  it('leaves out the amount for someone who may not see amounts, and a paid-off zero', () => {
    expect(buildBankDetailsText({ bank, companyName: 'X', invoiceNumber: 'INV-1', amount: 500, showAmounts: false })).not.toContain('Amount')
    expect(buildBankDetailsText({ bank, companyName: 'X', invoiceNumber: 'INV-1', amount: 0 })).not.toContain('Amount')
  })

  it('drops UPI for a foreign-currency invoice and states its own currency', () => {
    const text = buildBankDetailsText({ bank, companyName: 'X', invoiceNumber: 'INV-1', amount: 400, currency: 'AED' })
    expect(text).not.toContain('UPI')
    expect(text).toContain('AED 400.00')
  })

  it('skips the lines that are empty in Settings', () => {
    const text = buildBankDetailsText({ bank: bankDetailsFromSettings({ bank_upi: 'sample@upi' }), companyName: 'X' })
    expect(text).toContain('UPI: sample@upi')
    expect(text).not.toContain('A/C')
    expect(text).not.toContain('IFSC')
  })
})

describe('the number a WhatsApp link opens', () => {
  it('adds India\'s code to a local Indian mobile, with or without a leading 0', () => {
    expect(whatsappNumber('90000 00901')).toBe('919000000901')
    expect(whatsappNumber('090000 00901')).toBe('919000000901')
    expect(whatsappNumber('91 90000 00901')).toBe('919000000901')
  })

  it('adds the UAE code to a local UAE mobile when the client is in the UAE or billed in AED', () => {
    expect(whatsappNumber('050 000 0901', { country: 'UAE' })).toBe('971500000901')
    expect(whatsappNumber('0500000901', { currency: 'AED' })).toBe('971500000901')
    expect(whatsappNumber('971 50 000 0901')).toBe('971500000901')
  })

  it('gives up on a UAE landline or a short number, so WhatsApp lets you pick the chat', () => {
    expect(whatsappNumber('06 000 0901', { currency: 'AED' })).toBeNull()
    expect(whatsappNumber('060000901')).toBeNull()
    expect(whatsappShareUrl('hi', '060000901', { currency: 'AED' })).toBe('https://wa.me/?text=hi')
  })

  it('takes a number with + or 00 as it is', () => {
    expect(whatsappNumber('+44 7000 000901')).toBe('447000000901')
    expect(whatsappNumber('0044 7000 000901')).toBe('447000000901')
  })
})
