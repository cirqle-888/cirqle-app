/**
 * Mentions inside message text: finding `@handle` tokens so the bubble can
 * draw them as chips instead of plain text (pure — tested without React).
 *
 * A handle is what the composer writes: a CQID (`@CQID004`), `@everyone`,
 * `@channel`, a department slug (`@social-media`), or a room
 * (`#social-media-cirqle`). The caller says which handles are real for this
 * chat; anything else stays ordinary text, so an e-mail address, a stray @
 * or a plain #hashtag is left alone.
 */

export type MentionSigil = '@' | '#'

export type MentionSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string; handle: string; sigil: MentionSigil }

/** `@` or `#` at the start or after a non-word character, then a handle of up to 40 characters. */
const MENTION_RE = /(^|[^\w@#])([@#])([a-z0-9][a-z0-9._-]{0,39})/gi

/** Split text into plain runs and the mentions `known` recognises, in order. */
export function splitMentions(text: string, known: (handle: string, sigil: MentionSigil) => boolean): MentionSegment[] {
  if (!text.includes('@') && !text.includes('#')) return [{ type: 'text', text }]
  const out: MentionSegment[] = []
  let last = 0
  for (const m of text.matchAll(MENTION_RE)) {
    // Punctuation that ends a sentence belongs to the sentence, not the handle.
    const sigil = m[2] as MentionSigil
    const handle = m[3].replace(/[._-]+$/, '')
    if (!handle || !known(handle, sigil)) continue
    const start = (m.index ?? 0) + m[1].length
    const end = start + 1 + handle.length
    if (start > last) out.push({ type: 'text', text: text.slice(last, start) })
    out.push({ type: 'mention', text: text.slice(start, end), handle, sigil })
    last = end
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) })
  return out.length ? out : [{ type: 'text', text }]
}

/** Case-insensitive membership test: `@` handles from the first list, `#` rooms from the second. */
export function handleSet(handles: readonly string[], rooms: readonly string[] = []): (handle: string, sigil: MentionSigil) => boolean {
  const people = new Set(handles.map(h => h.toLowerCase()))
  const roomSet = new Set(rooms.map(h => h.toLowerCase()))
  return (handle, sigil) => (sigil === '#' ? roomSet : people).has(handle.toLowerCase())
}

/** `#social-media-cirqle` — how a room is written in a mention. */
export function roomSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}
