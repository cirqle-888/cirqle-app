/** `@social-media` — how a department is written in a mention. */
export function departmentSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/**
 * Whether lower-cased `text` @mentions `handle` as a whole word: the @ starts
 * the text or follows a space or punctuation (never inside an email such as
 * studio@design.in), and the handle is not just the start of a longer one.
 */
export function mentionsHandle(text: string, handle: string): boolean {
  if (!handle) return false
  const escaped = handle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![a-z0-9_.+-])@${escaped}(?![a-z0-9_-])`).test(text)
}

/** Does a message's metadata @mention this person? */
export function mentionsMe(metadata: unknown, employeeId: string): boolean {
  const list = (metadata as { mentions?: unknown } | null)?.mentions
  return Array.isArray(list) && list.includes(employeeId)
}
