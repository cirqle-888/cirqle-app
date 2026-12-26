/**
 * The two CSV files the Invoices screen writes: every loaded invoice, and the
 * ticked rows. Both go through the shared writer, so a client name that
 * begins with = + - or @ is written as text and not run as a formula when the
 * file is opened in a spreadsheet, and both start with a byte-order mark so a
 * name in another script opens readable in Excel.
 */

import { toCsv } from '@/lib/cashbook/bill'
import { getStatusLabel } from '@/lib/utils/invoice'

export interface ExportInvoice {
  invoice_number: string
  client?: { name?: string | null } | null
  status: string
  issue_date?: string | null
  due_date?: string | null
  currency?: string | null
  subtotal?: number | null
  discount_amount?: number | null
  tax_amount?: number | null
  total_amount?: number | null
  paid_amount?: number | null
}

const BOM = '\uFEFF'
const money = (n: number | null | undefined) => (Number(n) || 0).toFixed(2)
const balance = (inv: ExportInvoice) => Math.max(0, (Number(inv.total_amount) || 0) - (Number(inv.paid_amount) || 0))

export const ALL_INVOICES_HEADER = [
  'Invoice #', 'Client', 'Status', 'Issue Date', 'Due Date', 'Currency', 'Subtotal', 'Discount', 'Tax', 'Total', 'Paid', 'Balance',
] as const

/** "Export all invoices (CSV)": the invoices the page has loaded, amounts in each invoice's own currency. */
export function allInvoicesCsv(invoices: readonly ExportInvoice[]): string {
  return BOM + toCsv(ALL_INVOICES_HEADER, invoices.map(inv => [
    inv.invoice_number,
    inv.client?.name || '',
    inv.status,
    inv.issue_date || '',
    inv.due_date || '',
    inv.currency || 'INR',
    money(inv.subtotal || inv.total_amount),
    money(inv.discount_amount),
    money(inv.tax_amount),
    money(inv.total_amount),
    money(inv.paid_amount),
    money(balance(inv)),
  ]))
}

export const SELECTED_INVOICES_HEADER = [
  'Invoice #', 'Client', 'Issue Date', 'Due Date', 'Status', 'Total', 'Paid', 'Balance', 'Currency',
] as const

/** "Export Selected": the ticked rows. */
export function selectedInvoicesCsv(invoices: readonly ExportInvoice[]): string {
  return BOM + toCsv(SELECTED_INVOICES_HEADER, invoices.map(inv => [
    inv.invoice_number,
    inv.client?.name || '',
    inv.issue_date || '',
    inv.due_date || '',
    getStatusLabel(inv.status),
    Number(inv.total_amount) || 0,
    Number(inv.paid_amount) || 0,
    balance(inv),
    inv.currency || 'INR',
  ]))
}
