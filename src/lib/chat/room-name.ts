/**
 * Channel and group names in one standard form: "design-team" reads as
 * "Design Team", "seo_updates" as "SEO Updates".
 *
 * Applied when a name is shown (so rooms made before keep working, and their
 * `#design-team` mentions still match: `roomSlug` gives the same slug for
 * both forms) and when a name is saved. A word someone typed with capitals
 * ("iOS", "McDonald's") is left as they wrote it.
 */

/** Short forms that read as capitals. */
const ACRONYMS = new Set([
  'ai', 'api', 'b2b', 'b2c', 'ceo', 'cfo', 'coo', 'crm', 'cto', 'erp', 'faq', 'gst', 'hr', 'it', 'kpi',
  'mis', 'ooh', 'pr', 'qa', 'qc', 'roi', 'seo', 'sem', 'smm', 'sop', 'tv', 'ui', 'ux', 'vat', 'ppc', 'r&d',
])
/** Little joining words stay small, except first. */
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'with'])

function word(w: string, first: boolean): string {
  if (/[A-Z]/.test(w)) return w                    // typed with capitals: keep it
  if (ACRONYMS.has(w)) return w.toUpperCase()
  if (!first && SMALL.has(w)) return w
  return w.charAt(0).toUpperCase() + w.slice(1)
}

/** How a channel or group name is shown. */
export function roomTitle(name: string | null | undefined): string {
  const words = (name ?? '').trim().replace(/^#+/, '').split(/[\s_-]+/).filter(Boolean)
  return words.map((w, i) => word(w, i === 0)).join(' ')
}

/** How a channel or group name is saved: the shown form, at most 60 characters. */
export function standardRoomName(input: string | null | undefined): string {
  return roomTitle(input).slice(0, 60).trim()
}
