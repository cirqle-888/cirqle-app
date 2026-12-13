/**
 * Which status changes an invoice may take, decided in one place for the
 * single status picker and the bulk buttons (both run through the server
 * actions in invoices/actions.ts).
 *
 * "Money" means anything received: paid_amount > 0 or a live Cash Book
 * allocation. An invoice with money on it cannot go back to draft, reviewed
 * or cancelled — reverse the payment in the Cash Book first.
 */

export interface StatusCheckInvoice {
  status:         string
  total_amount:   number | null
  paid_amount:    number | null
  hasAllocations: boolean
}

const FROM: Record<string, string[]> = {
  draft:     ['reviewed', 'sent', 'overdue', 'cancelled'],
  reviewed:  ['draft'],
  sent:      ['draft', 'reviewed'],
  cancelled: ['draft', 'reviewed', 'sent', 'overdue'],
  paid:      ['sent', 'partial', 'overdue'],
  partial:   ['sent', 'overdue', 'paid'],
  overdue:   ['sent'],
  bad_debt:  ['sent', 'partial', 'overdue'],
}

const NEEDS_NO_MONEY = ['draft', 'reviewed', 'sent', 'cancelled']

/** null when allowed, else a short reason. */
export function statusChangeBlocked(inv: StatusCheckInvoice, to: string): string | null {
  const allowedFrom = FROM[to]
  if (!allowedFrom) return `Unknown status ${to}`
  if (inv.status === to) return `already ${to}`
  if (!allowedFrom.includes(inv.status)) return `cannot go from ${inv.status} to ${to}`
  const paid = Number(inv.paid_amount || 0)
  const total = Number(inv.total_amount || 0)
  const hasMoney = paid > 0.005 || inv.hasAllocations
  if (NEEDS_NO_MONEY.includes(to) && hasMoney) return 'has payments — reverse them in the Cash Book first'
  if (to === 'paid' && total - paid > 0.005) return 'balance still due — record the payment first'
  if (to === 'partial' && !(paid > 0.005 && paid < total - 0.005)) return 'only part-paid invoices can be partial'
  return null
}
