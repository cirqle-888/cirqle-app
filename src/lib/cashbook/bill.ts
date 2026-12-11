/**
 * Bills and brand totals for the cash book — pure, no database.
 *
 * A bill is ONE cash-book entry with line items:
 *
 *   bill total = sum of the items
 *   paid       = bill total − discount        (this is the entry's amount)
 *
 * and every entry belongs to exactly one brand for the brand-wise totals, so
 * the brands always add up to "All brands".
 */

import { round2 } from '@/lib/calculations/currency'
import { cashFlowContribution } from '@/lib/finance/cash-flow'

// ─── Line items ──────────────────────────────────────────────────────────────

export interface BillItem {
  name: string
  qty: number
  rate: number
  amount: number
  category?: string | null
  /** Reusable equipment: left out of the per-order cost. */
  is_reusable?: boolean
}

export const ITEM_CATEGORIES = ['Materials', 'Equipment', 'Printing', 'Packaging', 'Delivery', 'Other'] as const
export const PAID_VIA = ['cash', 'upi', 'card', 'bank', 'other'] as const

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : 0
}

/** qty × rate, to the paisa. */
export function lineAmount(qty: unknown, rate: unknown): number {
  return round2(num(qty) * num(rate))
}

/**
 * Clean items as typed (or sent by the connector): nameless rows are dropped,
 * a missing amount is qty × rate, a missing rate is amount ÷ qty, qty
 * defaults to 1. Negative numbers are never kept.
 */
export function normalizeItems(raw: readonly Partial<Record<keyof BillItem, unknown>>[] | null | undefined): BillItem[] {
  const out: BillItem[] = []
  for (const r of raw ?? []) {
    const name = String(r?.name ?? '').trim()
    if (!name) continue
    const qty = num(r.qty) > 0 ? num(r.qty) : 1
    let rate = Math.max(0, num(r.rate))
    let amount = Math.max(0, num(r.amount))
    if (!amount) amount = lineAmount(qty, rate)
    else if (!rate) rate = round2(amount / qty)
    const category = String(r.category ?? '').trim() || null
    out.push({ name, qty, rate, amount: round2(amount), category, is_reusable: r.is_reusable === true })
  }
  return out
}

export interface BillTotals {
  /** Sum of the items, before discount. */
  billTotal: number
  /** Never more than the bill. */
  discount: number
  /** What was actually paid: bill − discount. */
  paid: number
  /** Paid share of the reusable equipment (excluded from per-order cost). */
  reusable: number
  /** Paid minus the reusable share: what this bill adds to its order's cost. */
  orderCost: number
}

/**
 * The discount is spread across items in proportion to their amounts, so a
 * 10% discount takes 10% off the reusable equipment too.
 */
export function billTotals(items: readonly Pick<BillItem, 'amount' | 'is_reusable'>[], discountIn: unknown = 0): BillTotals {
  const billTotal = round2(items.reduce((s, i) => s + num(i.amount), 0))
  const discount = round2(Math.min(Math.max(0, num(discountIn)), billTotal))
  const paid = round2(billTotal - discount)
  const reusableGross = items.reduce((s, i) => s + (i.is_reusable ? num(i.amount) : 0), 0)
  const reusable = billTotal > 0 ? round2(reusableGross * (paid / billTotal)) : 0
  return { billTotal, discount, paid, reusable, orderCost: round2(paid - reusable) }
}

// ─── Brand of an entry ───────────────────────────────────────────────────────

export interface BrandRef { id: string; name: string; is_default?: boolean; short_code?: string | null; color?: string | null }

export interface BrandedRow {
  brand_id?: string | null
  client_id?: string | null
}

/**
 * The one brand a client's money counts under, from the brands the client
 * belongs to: the only one; else the default if it is among them; else the
 * first in display order. No brand at all = the default.
 */
export function primaryClientBrand(brandIds: Iterable<string> | null | undefined, brands: readonly BrandRef[]): string | null {
  const def = brands.find(b => b.is_default)?.id ?? brands[0]?.id ?? null
  const set = new Set(brandIds ?? [])
  if (set.size === 0) return def
  if (set.size === 1) return [...set][0]
  if (def && set.has(def)) return def
  return brands.find(b => set.has(b.id))?.id ?? def
}

/**
 * Which brand an entry belongs to. An explicit brand wins; a client's money
 * follows the client's brand; everything else is the default brand — which
 * is how every entry written before brands existed reads.
 */
export function entryBrandId(row: BrandedRow, brands: readonly BrandRef[], clientBrand: Readonly<Record<string, string>> = {}): string | null {
  const def = brands.find(b => b.is_default)?.id ?? brands[0]?.id ?? null
  if (row.brand_id && brands.some(b => b.id === row.brand_id)) return row.brand_id
  if (row.client_id && clientBrand[row.client_id]) return clientBrand[row.client_id]
  return def
}

// ─── Brand-wise summary ──────────────────────────────────────────────────────

export interface SummaryRow extends BrandedRow {
  type: string
  amount_inr?: number | null
  entry_date?: string | null
  transfer_ref?: string | null
  reversal_of?: string | null
  category?: { name?: string | null } | null
}

export interface BrandLine { brandId: string | null; name: string; income: number; expense: number; net: number; count: number }

export interface BrandSummary {
  income: number
  expense: number
  net: number
  count: number
  /** Expenses by category, largest first. */
  byCategory: { category: string; total: number; count: number }[]
  /** Oldest month first. */
  byMonth: { month: string; income: number; expense: number; net: number }[]
  /** One line per brand that has entries, in brand order. Adds up to the totals. */
  byBrand: BrandLine[]
}

export interface SummaryFilter {
  /** null / '' = all brands. */
  brandId?: string | null
  from?: string | null
  to?: string | null
}

/** Keep the rows of one brand and date range (both optional, dates inclusive). */
export function filterRows<T extends SummaryRow>(
  rows: readonly T[], f: SummaryFilter, brands: readonly BrandRef[], clientBrand: Readonly<Record<string, string>> = {},
): T[] {
  return rows.filter(r => {
    const d = (r.entry_date ?? '').slice(0, 10)
    if (f.from && d < f.from) return false
    if (f.to && d > f.to) return false
    if (f.brandId && entryBrandId(r, brands, clientBrand) !== f.brandId) return false
    return true
  })
}

/**
 * Income, expense and net with the category, month and brand splits.
 * Transfers count as neither side and a reversal comes off the side it
 * reverses — the same rule as the Cash Book header (cashFlowContribution).
 */
export function summarize(
  rows: readonly SummaryRow[], brands: readonly BrandRef[], clientBrand: Readonly<Record<string, string>> = {},
): BrandSummary {
  let income = 0, expense = 0, count = 0
  const cats = new Map<string, { total: number; count: number }>()
  const months = new Map<string, { income: number; expense: number }>()
  const perBrand = new Map<string, { income: number; expense: number; count: number }>()
  for (const r of rows) {
    const c = cashFlowContribution(r)
    if (!c.inflow && !c.outflow) continue
    count++
    income += c.inflow
    expense += c.outflow
    if (c.outflow) {
      const name = r.category?.name || 'Uncategorised'
      const cat = cats.get(name) ?? { total: 0, count: 0 }
      cat.total += c.outflow; cat.count++
      cats.set(name, cat)
    }
    const m = (r.entry_date ?? '').slice(0, 7) || 'No date'
    const mo = months.get(m) ?? { income: 0, expense: 0 }
    mo.income += c.inflow; mo.expense += c.outflow
    months.set(m, mo)
    const key = entryBrandId(r, brands, clientBrand) ?? ''
    const b = perBrand.get(key) ?? { income: 0, expense: 0, count: 0 }
    b.income += c.inflow; b.expense += c.outflow; b.count++
    perBrand.set(key, b)
  }
  const order = new Map(brands.map((b, i) => [b.id, i]))
  return {
    income: round2(income), expense: round2(expense), net: round2(income - expense), count,
    byCategory: [...cats].map(([category, v]) => ({ category, total: round2(v.total), count: v.count }))
      .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category)),
    byMonth: [...months].sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({ month, income: round2(v.income), expense: round2(v.expense), net: round2(v.income - v.expense) })),
    byBrand: [...perBrand]
      .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
      .map(([id, v]) => ({
        brandId: id || null, name: brands.find(b => b.id === id)?.name ?? 'Unbranded',
        income: round2(v.income), expense: round2(v.expense), net: round2(v.income - v.expense), count: v.count,
      })),
  }
}

// ─── Export ──────────────────────────────────────────────────────────────────

const cell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Rows → CSV text (RFC 4180, formula-safe). */
export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [header, ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n'
}
