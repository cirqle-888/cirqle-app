/**
 * Bills and brand totals for the cash book — pure, no database.
 *
 * A bill is ONE cash-book entry with line items:
 *
 *   bill total = sum of the items
 *   paid       = bill total − discount        (this is the entry's amount)
 *
 * and every entry belongs to exactly one line of the brand-wise totals (the
 * parent company before the books split, one brand after), so the lines
 * always add up to "All brands" — the parent company's own total.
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

// ─── Brand and department of an entry ────────────────────────────────────────

/**
 * The day the books split. Up to the end of November 2026 everything is the
 * parent company's (Cirqle) and is not divided; from this date every entry
 * also belongs to one brand and, where it has one, a department. "All
 * brands" is always the parent: every entry, both sides of the date.
 */
export const BOOKS_SPLIT_FROM = '2026-12-01'

export interface BrandRef { id: string; name: string; is_default?: boolean; short_code?: string | null; color?: string | null }
/** A department (service category). Its brand is its own, or the default brand. */
export interface DeptRef { id: string; name: string; brand_id?: string | null }

export interface BrandedRow {
  brand_id?: string | null
  department_id?: string | null
  client_id?: string | null
  entry_date?: string | null
}

/** Everything needed to say which brand and department an entry is in. */
export interface BookCtx {
  brands: readonly BrandRef[]
  /** Client id → the brand its money counts under. */
  clientBrand?: Readonly<Record<string, string>>
  departments?: readonly DeptRef[]
  /** Client id → its department, where the client is tied to one. */
  clientDept?: Readonly<Record<string, string>>
  /** Entries before this date are the parent company's, undivided. null = no such date. */
  splitFrom?: string | null
}

const defaultId = (brands: readonly BrandRef[]) => brands.find(b => b.is_default)?.id ?? brands[0]?.id ?? null

/** Is the entry from before the books split (parent company only)? */
export function beforeSplit(row: BrandedRow, ctx: Pick<BookCtx, 'splitFrom'>): boolean {
  return !!ctx.splitFrom && !!row.entry_date && row.entry_date.slice(0, 10) < ctx.splitFrom
}

/**
 * The one brand a client's money counts under, from the brands the client
 * belongs to: the only one; else the default if it is among them; else the
 * first in display order. No brand at all = the default.
 */
export function primaryClientBrand(brandIds: Iterable<string> | null | undefined, brands: readonly BrandRef[]): string | null {
  const def = defaultId(brands)
  const set = new Set(brandIds ?? [])
  if (set.size === 0) return def
  if (set.size === 1) return [...set][0]
  if (def && set.has(def)) return def
  return brands.find(b => set.has(b.id))?.id ?? def
}

/**
 * The department an entry belongs to, or null. Its own department wins; a
 * client's money follows the client's department. Before the split: none.
 */
export function entryDepartmentId(row: BrandedRow, ctx: BookCtx): string | null {
  if (beforeSplit(row, ctx)) return null
  const depts = ctx.departments ?? []
  if (row.department_id && depts.some(d => d.id === row.department_id)) return row.department_id
  const viaClient = row.client_id ? ctx.clientDept?.[row.client_id] : null
  return viaClient && depts.some(d => d.id === viaClient) ? viaClient : null
}

/**
 * Which brand an entry belongs to; null = the parent company, undivided
 * (an entry from before the split). An explicit brand wins; then the brand
 * of its department; then the client's brand; everything else is the
 * default brand.
 */
export function entryBrandId(row: BrandedRow, ctx: BookCtx): string | null {
  if (beforeSplit(row, ctx)) return null
  const def = defaultId(ctx.brands)
  if (row.brand_id && ctx.brands.some(b => b.id === row.brand_id)) return row.brand_id
  const dept = row.department_id ? (ctx.departments ?? []).find(d => d.id === row.department_id) : null
  if (dept) return dept.brand_id && ctx.brands.some(b => b.id === dept.brand_id) ? dept.brand_id : def
  if (row.client_id && ctx.clientBrand?.[row.client_id]) return ctx.clientBrand[row.client_id]
  return def
}

// ─── Brand-wise summary ──────────────────────────────────────────────────────

export interface SummaryRow extends BrandedRow {
  type: string
  amount_inr?: number | null
  transfer_ref?: string | null
  reversal_of?: string | null
  category?: { name?: string | null } | null
}

export interface BrandLine { brandId: string | null; name: string; income: number; expense: number; net: number; count: number }
export interface DeptLine { departmentId: string | null; name: string; income: number; expense: number; net: number; count: number }

/** The line for entries from before the split. */
export const PARENT_LINE = 'Cirqle — before the split'
export const NO_DEPARTMENT = 'No department'

export interface BrandSummary {
  income: number
  expense: number
  net: number
  count: number
  /** Expenses by category, largest first. */
  byCategory: { category: string; total: number; count: number }[]
  /** Oldest month first. */
  byMonth: { month: string; income: number; expense: number; net: number }[]
  /** The parent line (before the split) first, then one line per brand. Adds up to the totals. */
  byBrand: BrandLine[]
  /** Entries since the split, by department; "No department" last. */
  byDepartment: DeptLine[]
}

export interface SummaryFilter {
  /** null / '' = all brands (the parent company). */
  brandId?: string | null
  /** null / '' = every department. */
  departmentId?: string | null
  from?: string | null
  to?: string | null
}

/** Keep the rows of one brand, department and date range (all optional, dates inclusive). */
export function filterRows<T extends SummaryRow>(rows: readonly T[], f: SummaryFilter, ctx: BookCtx): T[] {
  return rows.filter(r => {
    const d = (r.entry_date ?? '').slice(0, 10)
    if (f.from && d < f.from) return false
    if (f.to && d > f.to) return false
    if (f.brandId && entryBrandId(r, ctx) !== f.brandId) return false
    if (f.departmentId && entryDepartmentId(r, ctx) !== f.departmentId) return false
    return true
  })
}

/**
 * Income, expense and net with the category, month, brand and department
 * splits. Transfers count as neither side and a reversal comes off the side
 * it reverses — the same rule as the Cash Book header (cashFlowContribution).
 */
export function summarize(rows: readonly SummaryRow[], ctx: BookCtx): BrandSummary {
  const { brands } = ctx
  const depts = ctx.departments ?? []
  let income = 0, expense = 0, count = 0
  const cats = new Map<string, { total: number; count: number }>()
  const months = new Map<string, { income: number; expense: number }>()
  const perBrand = new Map<string, { income: number; expense: number; count: number }>()
  const perDept = new Map<string, { income: number; expense: number; count: number }>()
  const bump = (m: Map<string, { income: number; expense: number; count: number }>, key: string, c: { inflow: number; outflow: number }) => {
    const v = m.get(key) ?? { income: 0, expense: 0, count: 0 }
    v.income += c.inflow; v.expense += c.outflow; v.count++
    m.set(key, v)
  }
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
    bump(perBrand, entryBrandId(r, ctx) ?? '', c)
    if (!beforeSplit(r, ctx)) bump(perDept, entryDepartmentId(r, ctx) ?? '', c)
  }
  const brandOrder = new Map(brands.map((b, i) => [b.id, i]))
  const deptOrder = new Map(depts.map((d, i) => [d.id, i]))
  const line = (v: { income: number; expense: number; count: number }) =>
    ({ income: round2(v.income), expense: round2(v.expense), net: round2(v.income - v.expense), count: v.count })
  return {
    income: round2(income), expense: round2(expense), net: round2(income - expense), count,
    byCategory: [...cats].map(([category, v]) => ({ category, total: round2(v.total), count: v.count }))
      .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category)),
    byMonth: [...months].sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({ month, income: round2(v.income), expense: round2(v.expense), net: round2(v.income - v.expense) })),
    // '' (the parent line) sorts first: −1.
    byBrand: [...perBrand]
      .sort(([a], [b]) => (a ? brandOrder.get(a) ?? 999 : -1) - (b ? brandOrder.get(b) ?? 999 : -1))
      .map(([id, v]) => ({
        brandId: id || null,
        name: id ? brands.find(b => b.id === id)?.name ?? 'Unbranded' : (ctx.splitFrom ? PARENT_LINE : 'Unbranded'),
        ...line(v),
      })),
    byDepartment: [...perDept]
      .sort(([a], [b]) => (a ? deptOrder.get(a) ?? 998 : 999) - (b ? deptOrder.get(b) ?? 998 : 999))
      .map(([id, v]) => ({ departmentId: id || null, name: id ? depts.find(d => d.id === id)?.name ?? NO_DEPARTMENT : NO_DEPARTMENT, ...line(v) })),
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
