/**
 * Whom "Notify again" ticks first: for my own message, whoever has not seen
 * it; for someone else's, everyone but me and its sender. The picker lets the
 * person change it to exactly the members they want.
 */
export function notifyDefaults(
  m: { senderId: string | null; readerIds: readonly string[] },
  others: readonly string[],
  meId: string,
): string[] {
  const seen = new Set(m.readerIds)
  return m.senderId === meId ? others.filter(id => !seen.has(id)) : others.filter(id => id !== m.senderId)
}
