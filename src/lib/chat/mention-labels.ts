/**
 * Mentions in the message box read the way the writer sees people.
 *
 * A message always carries `@CQID004`: the server finds who was mentioned
 * from it, and people who may not see names never get one. But someone who
 * is allowed to see "Ajid Cholakkal" picks that name in the @ list, so the
 * box shows `@Ajid Cholakkal` while they type, and `toWireMentions` puts the
 * CQID back the moment the text leaves the box (send, schedule, reminder).
 */
export interface MentionPerson { label: string; cqid: string }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "@Ajid Cholakkal, see this" → "@CQID004, see this". Longest names first, whole names only. */
export function toWireMentions(text: string, people: MentionPerson[]): string {
  const named = people
    .filter(p => p.label && p.cqid && p.label !== p.cqid)
    .sort((a, b) => b.label.length - a.label.length)
  if (!named.length || !text.includes('@')) return text
  let out = text
  for (const p of named) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escape(p.label)}(?![\\p{L}\\p{N}_])`, 'giu')
    out = out.replace(re, (_m, pre: string) => `${pre}@${p.cqid}`)
  }
  return out
}
