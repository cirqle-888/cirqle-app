/**
 * Was this very request filed a moment ago? (pure)
 *
 * On a weak signal the answer to "Send" can be lost after the request was
 * saved. The form then says it could not reach us and keeps what was typed, so
 * the second tap on Send filed the same request again: two cards in the
 * Requests inbox and two emails to the team for one ask.
 *
 * A repeat is the same link sending exactly what it sent a moment ago. Anything
 * the person changed before sending again makes it a new request, as before.
 */

/** How long after a request the same one counts as a repeat. */
export const REPEAT_WINDOW_MS = 2 * 60_000

/** What the person typed or picked on the form, apart from the extra links. */
export const TYPED_FIELDS = [
  'title', 'description', 'remarks', 'design_plan', 'priority', 'due_date', 'is_planned',
  'content_link', 'reference_link', 'service_id', 'submitter_name', 'submitter_email', 'submitter_phone',
] as const

type Row = Record<string, unknown>

/**
 * The extra links, in the order typed. The database hands a saved link back
 * with its keys in its own order ("url" before "label"), so compare the values
 * and never the JSON text.
 */
function linkList(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value
    .map(l => `${String((l as Row | null)?.label ?? '')}\u0000${String((l as Row | null)?.url ?? '')}`)
    .join('\u0001')
}

/** True when the saved request holds exactly what is being sent now. */
export function isSameSubmission(saved: Row, sending: Row): boolean {
  return TYPED_FIELDS.every(f => (saved[f] ?? null) === (sending[f] ?? null))
    && linkList(saved.extra_links) === linkList(sending.extra_links)
}
