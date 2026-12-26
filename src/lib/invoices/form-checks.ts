/**
 * What the Invoices screen checks before it creates an invoice from its two
 * forms. Kept apart from the screen so the rules can be tested.
 */
import { round2 } from '@/lib/calculations/currency'

export interface GenTask {
  id: string
  currency?: string | null
  billing_amount?: number | null
  billing_amount_inr?: number | null
}

const currencyOf = (t: GenTask) => (t.currency || 'INR').toUpperCase()
/** The amount a task is billed at, in its own currency. */
export const taskBillAmount = (t: GenTask) => Number(t.billing_amount ?? t.billing_amount_inr ?? 0) || 0

/** The currencies among these tasks, in the order first met. */
export function selectionCurrencies(tasks: readonly GenTask[]): string[] {
  return [...new Set(tasks.map(currencyOf))]
}

/**
 * The total of the ticked tasks, when they share one currency. With more than
 * one there is no single total: 200 dollars and 3,000 rupees are not 3,200 of
 * anything.
 */
export function selectionTotal(tasks: readonly GenTask[]): { currency: string; total: number } | null {
  const currencies = selectionCurrencies(tasks)
  if (currencies.length !== 1) return null
  return { currency: currencies[0], total: tasks.reduce((s, t) => s + taskBillAmount(t), 0) }
}

/**
 * Why Generate may not create an invoice from these tasks, or null.
 *
 * An invoice has one currency and its lines are added up as they stand, so a
 * rupee task put on a dollar invoice was billed in dollars at face value
 * (₹3,000 became $3,000).
 */
export function generateSelectionRefusal(tasks: readonly GenTask[]): string | null {
  if (!tasks.length) return 'No tasks selected'
  const currencies = selectionCurrencies(tasks)
  if (currencies.length > 1) {
    return `These tasks are priced in ${currencies.join(' and ')}. An invoice has one currency: untick the tasks of one currency and create a second invoice for them.`
  }
  return null
}

export interface ManualLine { description: string; unit_price: number; total?: number }

/**
 * Why the manual invoice form may not be saved, or null. A row with a price
 * and no description used to be dropped without a word, so the invoice was
 * created for less than the total the form showed.
 */
export function manualInvoiceRefusal(items: readonly ManualLine[]): string | null {
  const unnamed = items.findIndex(it => !it.description.trim() && (Number(it.unit_price) || 0) !== 0)
  if (unnamed >= 0) return `Line ${unnamed + 1} has a price but no description. Describe it or clear its price.`
  return null
}

/**
 * The amount by which a payment being typed is more than what is owed, in the
 * invoice's currency; 0 when it is not. Half a paisa is not an excess.
 */
export function paymentExcess(balance: number, entered: number): number {
  const over = round2(entered - Math.max(0, balance))
  return over > 0.005 ? over : 0
}

export interface OpenInvoiceRow {
  total_amount?: number | null
  paid_amount?: number | null
  currency?: string | null
}

/**
 * What a client still owes on their other open invoices, for "Prev. Balance".
 *
 * Only invoices in THIS invoice's currency count: the figure is added to the
 * invoice at face value, so ₹25,000 owed must not become $25,000 on a dollar
 * invoice. The ones left out are counted so the screen can say so.
 */
export function previousBalanceFrom(rows: readonly OpenInvoiceRow[], currency: string | null | undefined): {
  pending: number; count: number; skipped: number
} {
  const want = (currency || 'INR').toUpperCase()
  let pending = 0, count = 0, skipped = 0
  for (const r of rows) {
    const owed = Math.max(0, (Number(r.total_amount) || 0) - (Number(r.paid_amount) || 0))
    if (owed <= 0.005) continue
    if ((r.currency || 'INR').toUpperCase() !== want) { skipped++; continue }
    pending += owed
    count++
  }
  return { pending: round2(pending), count, skipped }
}
