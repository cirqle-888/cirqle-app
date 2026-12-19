/**
 * Each chat's sync position: the moment it was last brought up to date.
 *
 * WHY: catching up used to mean reading the chat's newest page again. That
 * missed every change to an older message (an edit, a deletion, a reaction on
 * something said yesterday), and after a long time away it could not join the
 * new page to what was on screen, so the chat started again from the bottom.
 * With a position, the device asks only for what changed after it
 * (getChangesSince) and lays those changes over what it already has.
 *
 * The position is the server's clock when the answer was made. Rows written
 * by a request that was still finishing at that moment can carry an earlier
 * time, so every ask goes back SYNC_OVERLAP_MS; seeing a change twice is
 * harmless, because a change replaces its message by id.
 *
 * Pure, so the rules can be tested without a browser.
 */

import { isPending, savedIdOf } from './merge-messages'

/** The answer getChangesSince gives before the database has sync positions. */
export const SYNC_UNAVAILABLE = 'sync-unavailable'
/** How far back each ask reaches before the stored position. */
export const SYNC_OVERLAP_MS = 5_000

export type Syncable = { id: string; createdAt: string; deletedAt?: string | null }

/** The moment to ask from, for a stored position; null when there is none worth using. */
export function askFrom(syncAt: string | null | undefined): string | null {
  if (!syncAt) return null
  const t = Date.parse(syncAt)
  if (Number.isNaN(t)) return null
  return new Date(t - SYNC_OVERLAP_MS).toISOString()
}

/** The later of two positions (a position never moves back). */
export function laterPosition(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null
  if (!b) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

const byTime = <T extends Syncable>(x: T, y: T) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0)

/**
 * Lay the changes over the messages already held:
 *  - a changed message takes its old copy's place (or its pending twin's);
 *  - a new one newer than the oldest held joins, in time order;
 *  - one older than everything held is left out: that stretch was never
 *    loaded, and "load older" brings it with everything around it;
 *  - a message of mine still being sent stays last until its saved copy arrives.
 */
export function applyChanges<T extends Syncable>(held: readonly T[], changes: readonly T[]): T[] {
  if (!changes.length) return held.slice()
  const saved: T[] = []
  const pending: T[] = []
  for (const m of held) (isPending(m.id) ? pending : saved).push(m)
  const oldest = saved.length ? saved.reduce((a, m) => (m.createdAt < a ? m.createdAt : a), saved[0].createdAt) : null
  const byId = new Map(saved.map(m => [m.id, m]))
  for (const c of changes) {
    if (byId.has(c.id) || oldest === null || c.createdAt >= oldest || pending.some(p => savedIdOf(p.id) === c.id)) byId.set(c.id, c)
  }
  const merged = [...byId.values()].sort(byTime)
  const settled = new Set(merged.map(m => m.id))
  return [...merged, ...pending.filter(p => !settled.has(savedIdOf(p.id)))]
}
