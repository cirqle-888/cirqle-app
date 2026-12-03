/**
 * Mentions inside message text: finding `@handle` tokens so the bubble can
 * draw them as chips instead of plain text (pure — tested without React).
 *
 * A handle is what the composer writes: a CQID (`@CQID004`), `@everyone`,
 * `@channel`, or a department slug (`@social-media`). The caller says which
 * handles are real for this chat; anything else stays ordinary text, so an
 * e-mail address or a stray @ is left alone.
 */

export type MentionSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string; handle: string }

/** `@` at the start or after a non-word character, then a handle of up to 40 characters. */
const MENTION_RE = /(^|[^\w@])@([a-z0-9][a-z0-9._-]{0,39})/gi

/** Split text into plain runs and the mentions `known` recognises, in order. */
export function splitMentions(text: string, known: (handle: string) => boolean): MentionSegment[] {
  if (!text.includes('@')) return [{ type: 'text', text }]
  const out: MentionSegment[] = []
  let last = 0
  for (const m of text.matchAll(MENTION_RE)) {
    // Punctuation that ends a sentence belongs to the sentence, not the handle.
    const handle = m[2].replace(/[._-]+$/, '')
    if (!handle || !known(handle)) continue
    const start = (m.index ?? 0) + m[1].length
    const end = start + 1 + handle.length
    if (start > last) out.push({ type: 'text', text: text.slice(last, start) })
    out.push({ type: 'mention', text: text.slice(start, end), handle })
    last = end
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) })
  return out.length ? out : [{ type: 'text', text }]
}

/** Case-insensitive membership test over a list of handles. */
export function handleSet(handles: readonly string[]): (handle: string) => boolean {
  const set = new Set(handles.map(h => h.toLowerCase()))
  return handle => set.has(handle.toLowerCase())
}
