/**
 * How many invoices the Invoices page loads: the newest ones, to bound the
 * payload. Anything on that page that says "all" means "all of these".
 */
export const INVOICE_LIST_LIMIT = 500

/**
 * What to say after "Export all invoices" when the page is at its limit, so
 * the file is not taken for the whole book. Null when everything is loaded.
 */
export function exportCoverageNote(loaded: number, limit = INVOICE_LIST_LIMIT): string | null {
  if (loaded < limit) return null
  return `This page loads the newest ${limit} invoices, and the file holds those. Older invoices are not in it.`
}
