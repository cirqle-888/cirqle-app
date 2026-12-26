/**
 * Did a write made from the browser really save?
 *
 * The invoice tables answer a write the signed-in person may not make with no
 * error and no row. So "no error" is not "saved": the screen asks for the
 * changed rows back (`.select('id')`) and this reads the answer.
 */
export interface WriteAnswer {
  data?: readonly unknown[] | null
  error?: { message?: string | null } | null
}

/**
 * Why the write did not save, or null when it did.
 *
 * `what` finishes the sentence "Could not save …" (for example "the due
 * date"). A write that may rightly change no row (the lines of an invoice
 * that has none) passes `rowsExpected: false` and fails only on an error.
 */
export function writeFailure(res: WriteAnswer, what: string, rowsExpected = true): string | null {
  if (res.error) return `Could not save ${what}: ${res.error.message || 'the save failed'}. Nothing was changed.`
  if (rowsExpected && !(res.data && res.data.length > 0)) {
    return `Could not save ${what}: nothing was changed. You may not have permission to edit invoices, or this one was removed.`
  }
  return null
}

/** Why a read failed, or null. A failed read is not an empty list. */
export function readFailure(res: { error?: { message?: string | null } | null }, what: string): string | null {
  return res.error ? `Could not load ${what}: ${res.error.message || 'the read failed'}.` : null
}
