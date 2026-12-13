import { Currency } from '@/types'

// Hoisted formatter — instantiating Intl.NumberFormat is expensive (~50-200μs
// per call). When a table renders 1000+ rows each calling this 2-3 times,
// reusing one instance saves ~100-600ms of pure allocation.
const INR_FORMATTER = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
export function formatINR(amount: number): string {
  return INR_FORMATTER.format(amount)
}

const CURRENCY_DISPLAY_SYMBOLS: Record<Currency, string> = {
  INR: '₹',
  AED: 'AED ',
  SAR: 'SAR ',
  USD: '$',
  QAR: 'QAR ',
  GBP: '£',
  EUR: '€',
}

export function getCurrencySymbol(currency: Currency = 'INR'): string {
  return CURRENCY_DISPLAY_SYMBOLS[currency] || currency
}

export function formatCurrency(amount: number, currency: Currency = 'INR'): string {
  return `${getCurrencySymbol(currency)}${amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
}

export function formatCompact(amount: number): string {
  // Compact by size, then put the sign in front: -₹1.50L, not ₹-150000.00.
  const sign = amount < 0 ? '-' : ''
  const a = Math.abs(amount)
  if (a >= 100000) return `${sign}₹${(a / 100000).toFixed(2)}L`
  if (a >= 1000) return `${sign}₹${(a / 1000).toFixed(2)}K`
  return `${sign}₹${a.toFixed(2)}`
}

/**
 * A rupee amount for display: whole rupees by default (₹1,23,457), or `dp`
 * decimals (inr(n, 2) → ₹1,23,456.50). Negatives read -₹500. Use this instead
 * of a local `inr` copy, so a figure reads the same on every page.
 */
export function inr(n: number | null | undefined, dp = 0): string {
  const v = Number(n ?? 0) || 0
  const text = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })
  // No minus on an amount that rounds to zero (-0.3 → ₹0, not -₹0).
  const showsNonZero = Math.round(Math.abs(v) * 10 ** dp) > 0
  return `${v < 0 && showsNonZero ? '-' : ''}₹${text}`
}

// ── FX helpers ────────────────────────────────────────────────────────────────
// Shared by the <CurrencyAmountInput> widget (cashbook + invoice payments) and
// server-side payment/entry writes so the foreign → rate → INR math is identical
// everywhere. Rates are stored numeric(18,6); money numeric(14,2).

/** Round to 2 decimals (money), guarding against binary-float drift. */
export function round2(n: number): number {
  return Math.round(((n || 0) + Number.EPSILON) * 100) / 100
}

/** INR base value for a foreign amount at a given rate: base = foreign × rate. */
export function computeInr(foreignAmount: number, rate: number): number {
  return round2((foreignAmount || 0) * (rate || 0))
}

/** Implied rate from a known INR amount and foreign amount: rate = INR ÷ foreign. */
export function computeRate(inrAmount: number, foreignAmount: number): number {
  if (!foreignAmount) return 0
  return Math.round(((inrAmount || 0) / foreignAmount) * 1e6) / 1e6
}
