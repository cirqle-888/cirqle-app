/**
 * "Clear chat": the messages up to a moment are hidden for one person only.
 * Nothing is deleted — others still see everything, and the clear can be
 * undone for CLEAR_UNDO_DAYS.
 */
export const CLEAR_UNDO_DAYS = 30
const DAY_MS = 86_400_000

/** Until when the latest clear can be undone, or null when there is none. */
export function clearUndoUntil(clearedAt: string | null | undefined): Date | null {
  if (!clearedAt) return null
  const t = Date.parse(clearedAt)
  return Number.isFinite(t) ? new Date(t + CLEAR_UNDO_DAYS * DAY_MS) : null
}

export function canUndoClear(clearedAt: string | null | undefined, now = Date.now()): boolean {
  const until = clearUndoUntil(clearedAt)
  return !!until && now < until.getTime()
}

/** Is a message from this moment cleared away for me? */
export function isCleared(createdAt: string, clearedAt: string | null | undefined): boolean {
  return !!clearedAt && createdAt <= clearedAt
}
