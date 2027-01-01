import { describe, expect, it } from 'vitest'
import { statusChangeBlocked } from './status-change'

const inv = (status: string, paid = 0, total = 1000, hasAllocations = false) =>
  ({ status, paid_amount: paid, total_amount: total, hasAllocations })

describe('statusChangeBlocked', () => {
  it('bulk Mark Reviewed only from draft, Mark Sent only from draft/reviewed', () => {
    expect(statusChangeBlocked(inv('draft'), 'reviewed')).toBeNull()
    expect(statusChangeBlocked(inv('paid', 1000), 'reviewed')).not.toBeNull()
    expect(statusChangeBlocked(inv('reviewed'), 'sent')).toBeNull()
    expect(statusChangeBlocked(inv('paid', 1000), 'sent')).not.toBeNull()
  })
  it('never cancels or reverts an invoice with money on it', () => {
    expect(statusChangeBlocked(inv('paid', 1000), 'cancelled')).not.toBeNull()
    expect(statusChangeBlocked(inv('sent', 0, 1000, true), 'cancelled')).not.toBeNull()
    expect(statusChangeBlocked(inv('partial', 400), 'draft')).not.toBeNull()
    expect(statusChangeBlocked(inv('sent'), 'cancelled')).toBeNull()
  })
  it('paid needs the balance cleared; partial needs a part payment', () => {
    expect(statusChangeBlocked(inv('sent', 400), 'paid')).not.toBeNull()
    expect(statusChangeBlocked(inv('partial', 1000), 'paid')).toBeNull()
    expect(statusChangeBlocked(inv('sent', 0), 'partial')).not.toBeNull()
  })
  it('a bad debt can be reopened when the client pays after all, but not to draft', () => {
    expect(statusChangeBlocked(inv('bad_debt'), 'sent')).toBeNull()
    expect(statusChangeBlocked(inv('bad_debt'), 'overdue')).toBeNull()
    expect(statusChangeBlocked(inv('bad_debt', 400), 'partial')).toBeNull()
    expect(statusChangeBlocked(inv('bad_debt', 400), 'sent')).not.toBeNull()
    expect(statusChangeBlocked(inv('bad_debt'), 'draft')).not.toBeNull()
  })
})
