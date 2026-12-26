/**
 * Client-facing invoice sharing helpers — the public hosted-invoice link and
 * the WhatsApp message text. Shared by the Invoices page and the Follow-ups page
 * so every "Share via WhatsApp" entry point uses the same client-safe link.
 */

import { DEFAULT_TEMPLATES, renderTemplate } from '@/lib/messaging/templates'
import { getCurrencySymbol } from '@/lib/calculations/currency'
import type { Currency } from '@/types'

const DEFAULT_ORIGIN = 'https://app.cirqle.work'

/** Absolute URL of the public (no-login) hosted invoice page. */
export function publicInvoiceUrl(token: string | null | undefined, origin?: string): string {
  if (!token) return ''
  const base = origin || (typeof window !== 'undefined' ? window.location.origin : DEFAULT_ORIGIN)
  return `${base}/i/${token}`
}

/**
 * The amount as the client is billed: rupees as before (whole rupees), any
 * other currency with its own sign and two decimals. The sign used to be ₹
 * whatever the invoice's currency, so a $500 invoice went out as "₹500".
 */
const fmtAmt  = (n: number, currency?: string | null) => {
  const cur = (currency || 'INR').toUpperCase()
  if (cur === 'INR') return `₹${Math.round(n).toLocaleString('en-IN')}`
  return `${getCurrencySymbol(cur as Currency)}${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
const fmtDate = (s?: string | null) => {
  const d = s ? new Date(s) : null
  return d && !isNaN(d.getTime())
    ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : ''
}

/** A single-invoice share message (used after Mark Sent + the Invoices page). */
export function buildInvoiceShareText(opts: {
  invoiceNumber: string
  clientName?:   string | null
  companyName:   string
  amount?:       number | null
  /** The currency `amount` is in: the invoice's own. Rupees when left out. */
  currency?:     string | null
  dueDate?:      string | null
  showAmounts:   boolean
  link:          string
  template?:     string   // editable override from Settings → Message Templates
}): string {
  const { invoiceNumber, clientName, companyName, amount, currency, dueDate, showAmounts, link, template } = opts
  return renderTemplate(template || DEFAULT_TEMPLATES.invoiceShare, {
    client_name:    clientName || '',
    invoice_number: invoiceNumber,
    company_name:   companyName,
    amount:         showAmounts && amount != null ? fmtAmt(amount, currency) : '',
    due_date:       fmtDate(dueDate),
    link:           link || '',
  })
}

/**
 * What a payment reminder asks for: the open balance in the invoice's own
 * currency when it is known, with that currency; otherwise the rupee figure.
 * The Follow-ups page used to quote the rupee value for every invoice, so a
 * client billed $500 was reminded of "₹41,750".
 */
export function reminderAmount(inv: {
  currency?: string | null
  outstanding?: number | null
  outstandingCcy?: number | null
}): { amount: number | null; currency: string } {
  if (inv.outstandingCcy != null) return { amount: inv.outstandingCcy, currency: (inv.currency || 'INR').toUpperCase() }
  return { amount: inv.outstanding ?? null, currency: 'INR' }
}

/** Build a wa.me deep link. 10-digit numbers are assumed Indian (prefix 91). */
export function whatsappShareUrl(text: string, phone?: string | null): string {
  let digits = (phone || '').replace(/\D/g, '')
  if (digits.length === 10) digits = '91' + digits
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/'
  return `${base}?text=${encodeURIComponent(text)}`
}
