/**
 * Task status rules shared by every place a person or the AI connector moves
 * a task by hand (Tasks page row, bulk bar, Edit modal, MCP set_task_status).
 *
 * 'invoiced' (and the legacy 'paid') belong to invoicing: sending an invoice
 * sets them and reverting/cancelling/deleting that invoice clears them. Moving
 * an invoiced task back to Done by hand makes the database trigger bill it a
 * second time on a new draft, so it is refused here.
 */
export const INVOICE_LOCKED_STATUSES = ['invoiced', 'paid'] as const

export function isInvoiceLocked(status: string | null | undefined): boolean {
  return (INVOICE_LOCKED_STATUSES as readonly string[]).includes(String(status ?? ''))
}

/** Can a task be moved by hand from `from` to `to`? null when it can. */
export function manualStatusProblem(from: string | null | undefined, to: string): string | null {
  if (from === to) return null
  if (isInvoiceLocked(from)) return 'It is already invoiced; change it from the invoice instead.'
  if (isInvoiceLocked(to)) return 'Invoiced is set by sending the invoice, not by hand.'
  return null
}
