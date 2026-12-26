/**
 * Adding up amounts that are not all in one currency.
 *
 * A discount, an advance or an expense is stored in its invoice's currency.
 * The Invoices screen used to add them all and print one figure with a rupee
 * sign, so ₹1,000 and $50 read "₹1,050.00".
 */
import { round2 } from '@/lib/calculations/currency'

export interface CurrencyTotal { currency: string; total: number }

/** One total per currency, largest first; a blank currency counts as INR. */
export function totalsByCurrency<T>(
  rows: readonly T[],
  amountOf: (row: T) => number | null | undefined,
  currencyOf: (row: T) => string | null | undefined,
): CurrencyTotal[] {
  const sums = new Map<string, number>()
  for (const row of rows) {
    const currency = (currencyOf(row) || 'INR').toUpperCase()
    sums.set(currency, (sums.get(currency) || 0) + (Number(amountOf(row)) || 0))
  }
  return [...sums.entries()]
    .map(([currency, total]) => ({ currency, total: round2(total) }))
    .sort((a, b) => b.total - a.total || a.currency.localeCompare(b.currency))
}

/** "₹1,000.00 + $50.00"; `zero` when there is nothing to add. */
export function joinCurrencyTotals(
  totals: readonly CurrencyTotal[],
  format: (amount: number, currency: string) => string,
  zero: string,
): string {
  return totals.length ? totals.map(t => format(t.total, t.currency)).join(' + ') : zero
}

/**
 * The currency a discount entry's amount is in: its invoice's. The client's
 * default is only a fallback for an entry whose invoice is gone; the screen
 * used to prefer it, which mislabels any invoice not in the client's default.
 */
export function discountEntryCurrency(entry: {
  invoice?: { currency?: string | null } | null
  client?: { default_currency?: string | null } | null
}): string {
  return (entry.invoice?.currency || entry.client?.default_currency || 'INR').toUpperCase()
}
