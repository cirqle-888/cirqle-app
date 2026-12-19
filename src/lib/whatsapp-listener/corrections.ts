/**
 * WhatsApp listener — the client's corrections to a flyer as a checklist.
 *
 * After a design goes out, clients answer with marked-up crops and short
 * captions ("4.99", "Photo change", "Remove", "1pc / customer", "2days").
 * Each one is kept under the flyer's list (offer-plan.ts notesWithFollowUp);
 * this names what kind of change it is, so the note reads as a checklist
 * ("☐ Price: …") and the approved flyer can suggest the contributions.
 * Pure: no database, no AI.
 */

export type ChangeKind = 'price' | 'remove' | 'photo' | 'limit' | 'days' | 'date' | 'name'

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  price: 'Price', remove: 'Remove', photo: 'Photo', limit: 'Limit', days: 'Days', date: 'Date', name: 'Name',
}

/** The contribution each kind of change is paid under (parameters in Contributions). */
export const CHANGE_CONTRIBUTION: Partial<Record<ChangeKind, string>> = {
  price: 'Price Updating', name: 'Product Name Updating', photo: 'Photo Updating',
  limit: 'Limit Updating', days: 'Limit Updating', date: 'Date Change',
}

const RULES: [ChangeKind, RegExp][] = [
  ['remove', /\b(remove|delete|cancel|venda|ozhivakk|maatt?uka)\b/i],
  ['photo', /\b(photo|image|pic|picture|foto)\b/i],
  ['limit', /\b(\d\s*pcs?\s*(\/|per)\s*customer|per\s*customer|limit|minimum|min\.?\s*purchase|parches)\b/i],
  ['days', /\b(\d\s*days?|thu(rs)?(day)?|fri(day)?|sat(urday)?|sun(day)?|mon(day)?|tue(s)?(day)?|wed(nesday)?)\b/i],
  ['date', /\b(date|valid|offer\s*period)\b/i],
  ['name', /\b(spelling|spell|name|wrong\s*word)\b/i],
]
const PRICE = /(^|\s)\d{1,4}(\.\d{1,2})?(\s|$)/

/** What kind of change a caption or short message asks for, or null when it is not clear. */
export function changeKind(text: string | null | undefined): ChangeKind | null {
  const t = (text || '').trim()
  if (!t || t.length > 160) return null
  for (const [kind, re] of RULES) if (re.test(t)) return kind
  if (PRICE.test(t)) return 'price'
  return null
}

/** The checklist mark a follow-up line starts with, e.g. "☐ Price:". */
export const changeMark = (kind: ChangeKind) => `☐ ${CHANGE_LABEL[kind]}:`

/** How many changes of each kind the follow-up lines hold. */
export function changeCounts(followUps: readonly string[]): Partial<Record<ChangeKind, number>> {
  const out: Partial<Record<ChangeKind, number>> = {}
  for (const line of followUps) {
    for (const kind of Object.keys(CHANGE_LABEL) as ChangeKind[]) {
      if (line.includes(changeMark(kind))) { out[kind] = (out[kind] || 0) + 1; break }
    }
  }
  return out
}

/** "Suggested contributions: Price Updating 19 · Photo Updating 12", or '' when there were no changes. */
export function contributionHint(counts: Partial<Record<ChangeKind, number>>): string {
  const totals = new Map<string, number>()
  for (const [kind, n] of Object.entries(counts) as [ChangeKind, number][]) {
    const param = CHANGE_CONTRIBUTION[kind]
    if (param && n) totals.set(param, (totals.get(param) || 0) + n)
  }
  if (!totals.size) return ''
  return 'Suggested contributions (check, then enter on the task): ' + [...totals.entries()].map(([p, n]) => `${p} ${n}`).join(' · ') + '.'
}
