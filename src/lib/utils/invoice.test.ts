import { describe, it, expect } from 'vitest'
import { getNextAction, isOverdue, nextActionFor } from './invoice'

describe('isOverdue', () => {
  it('flags a sent or part-paid invoice past its due date', () => {
    expect(isOverdue('2020-01-01', 'sent')).toBe(true)
    expect(isOverdue('2020-01-01', 'partial')).toBe(true)
    expect(isOverdue('', 'sent', '2020-01-01')).toBe(true)   // net-30 from issue
  })
  it('never flags an unsent, settled or written-off invoice', () => {
    for (const status of ['draft', 'reviewed', 'paid', 'cancelled', 'bad_debt'])
      expect(isOverdue('2020-01-01', status)).toBe(false)
  })
  it('does not flag an invoice not yet due', () => {
    expect(isOverdue('2999-01-01', 'sent')).toBe(false)
  })
})

describe('nextActionFor', () => {
  it('offers review and send as before', () => {
    expect(nextActionFor({ status: 'draft', total_amount: 18000, paid_amount: 0 })).toEqual({ label: 'Mark Reviewed', next: 'reviewed' })
    expect(nextActionFor({ status: 'reviewed', total_amount: 18000, paid_amount: 0 })).toEqual({ label: 'Mark Sent', next: 'sent' })
  })

  it('does not offer Mark Partial on a sent invoice with nothing paid', () => {
    expect(getNextAction('sent')).toEqual({ label: 'Mark Partial', next: 'partial' })
    expect(nextActionFor({ status: 'sent', total_amount: 25000, paid_amount: 0 })).toBeNull()
    expect(nextActionFor({ status: 'sent', total_amount: 25000, paid_amount: null })).toBeNull()
  })

  it('offers Mark Partial when a sent invoice really is part-paid', () => {
    expect(nextActionFor({ status: 'sent', total_amount: 25000, paid_amount: 10000 })).toEqual({ label: 'Mark Partial', next: 'partial' })
  })

  it('does not offer Mark Partial on a sent invoice that is paid in full', () => {
    expect(nextActionFor({ status: 'sent', total_amount: 25000, paid_amount: 25000 })).toBeNull()
  })

  it('offers Mark Paid only when nothing is left to pay', () => {
    expect(nextActionFor({ status: 'partial', total_amount: 40000, paid_amount: 15000 })).toBeNull()
    expect(nextActionFor({ status: 'partial', total_amount: 40000, paid_amount: 40000 })).toEqual({ label: 'Mark Paid', next: 'paid' })
    expect(nextActionFor({ status: 'partial', total_amount: 40000, paid_amount: 39999.999 })).toEqual({ label: 'Mark Paid', next: 'paid' })
  })

  it('offers nothing on a closed invoice', () => {
    for (const status of ['paid', 'cancelled', 'bad_debt', 'overdue']) {
      expect(nextActionFor({ status, total_amount: 100, paid_amount: 100 })).toBeNull()
    }
  })
})
