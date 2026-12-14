/**
 * Quick tasks: a list typed or pasted in chat, one task per line, turned into
 * requests in one go. Bullets and numbering people type out of habit are
 * dropped, and so is the "/" (or "/task") that opened it from the message box.
 */
export const QUICK_TASKS_MAX = 30

/** The tasks in a typed list: one per line, without bullets, numbers or blanks. */
export function parseQuickTasks(text: string): string[] {
  const out: string[] = []
  for (const raw of text.replace(/^\s*\/(?:tasks?\b)?/i, '').split(/\r?\n/)) {
    // A bullet and a box together ("- [ ] …") are both dropped.
    let line = raw
    for (let i = 0; i < 2; i++) line = line.replace(/^\s*(?:[-*•+–]|\d{1,3}[.)]|\[\s?[xX]?\s?\])\s*/, '')
    line = line
      .replace(/\s+/g, ' ')
      .trim()
    if (line) out.push(line.slice(0, 200))
    if (out.length === QUICK_TASKS_MAX) break
  }
  return out
}

/** The message box opens Quick tasks when its text starts with "/" (or "/task"). */
export function wantsQuickTasks(draft: string): boolean {
  return /^\/(?:t(?:a(?:s(?:ks?)?)?)?)?(?:\s|$)/i.test(draft)
}
