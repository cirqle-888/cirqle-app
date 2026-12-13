/**
 * The one rule for an invoice's subtotal, tax and total, and for the status
 * that follows from what has been paid against it.
 *
 * subtotal = task/manual lines + rebilled expense lines
 * tax      = subtotal × tax_rate / 100 when a rate is set, else the stored
 *            fixed tax amount
 * total    = subtotal + tax − discount + previous balance, never below 0
 *
 * Every save that changes a line, the tax, the discount or the previous
 * balance goes through recalcInvoiceTotals (invoices/actions.ts), which uses
 * this, so the stored subtotal can no longer drift from the lines.
 */

import { round2 as r2 } from '@/lib/calculations/currency'

export interface InvoiceTotalsInput {
  lineTotals:      (number | null | undefined)[]
  expenseAmounts:  (number | null | undefined)[]
  taxRate?:        number | null
  taxAmount?:      number | null
  discount?:       number | null
  previousBalance?: number | null
}

export interface InvoiceTotals {
  subtotal:     number
  tax_amount:   number
  total_amount: number
}

export function computeInvoiceTotals(i: InvoiceTotalsInput): InvoiceTotals {
  const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((s, x) => s + (Number(x) || 0), 0)
  const subtotal = r2(sum(i.lineTotals) + sum(i.expenseAmounts))
  const rate = Number(i.taxRate || 0)
  const tax_amount = rate > 0 ? r2(subtotal * rate / 100) : r2(Number(i.taxAmount || 0))
  const total_amount = Math.max(0, r2(subtotal + tax_amount - Number(i.discount || 0) + Number(i.previousBalance || 0)))
  return { subtotal, tax_amount, total_amount }
}

/** Statuses whose paid/partial state follows the money. */
const MONEY_STATUSES = ['sent', 'partial', 'overdue', 'paid']

/**
 * Status after the total or the paid amount changed. Draft, reviewed,
 * cancelled and bad-debt invoices keep their status: only a sent invoice
 * moves between sent/overdue, partial and paid.
 */
export function deriveInvoiceStatus(status: string, total: number, paid: number): string {
  if (!MONEY_STATUSES.includes(status)) return status
  if (total > 0 && paid >= total - 0.005) return 'paid'
  if (paid > 0.005) return 'partial'
  return status === 'paid' || status === 'partial' ? 'sent' : status
}

/** The open balance in the invoice's own currency, rounded to paise. */
export function openBalance(total: number | null | undefined, paid: number | null | undefined): number {
  return Math.max(0, r2((Number(total) || 0) - (Number(paid) || 0)))
}
