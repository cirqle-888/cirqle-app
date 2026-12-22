/**
 * The phone app's one question to the server: "what changed since here?"
 * (migration 20261222100000, chat_feed). A position is a place in the
 * database's own list of changes, not a time, so a message saved slowly can
 * never fall behind it and be missed.
 *
 * Pure, so the rules can be tested without a database.
 */
import { isCleared } from './clear-chat'

/** One line of the list, as chat_feed returns it. */
export interface FeedRow { c: string; m: string | null; k: 'message' | 'chat' | 'reset' }
export interface FeedPage { cursor: string; more: boolean; reset: boolean; waiting: boolean; rows: FeedRow[] }

/** How many changes one answer carries. */
export const FEED_LIMIT = 200

/** A position as the database writes it: `<transaction>:<place>`. */
export const isFeedCursor = (v: string) => /^\d{1,19}:\d{1,18}$/.test(v)

/** The database has no list of changes yet: the function is not there. */
export const isFeedMissing = (error: { code?: string; message?: string }) =>
  error.code === 'PGRST202' || error.code === '42883'

/**
 * What to read and what to tell the phone, from one page of the list. A chat
 * that starts again is told so only: its messages are read afresh. A chat a
 * unit line closes to this person is left out altogether.
 */
export function planFeed(rows: readonly FeedRow[], blocked: ReadonlySet<string>) {
  const open = rows.filter(r => !blocked.has(r.c))
  const resetChats = [...new Set(open.filter(r => r.k === 'reset').map(r => r.c))]
  const starting = new Set(resetChats)
  const messageIds = [...new Set(open.filter(r => r.k === 'message' && r.m && !starting.has(r.c)).map(r => r.m as string))]
  const listChanged = open.some(r => r.k !== 'message')
  return { resetChats, messageIds, listChanged }
}

/** Splits what was read into what the phone keeps and what it must drop. */
export function settleFeed<T extends { id: string; conversation_id: string; created_at: string }>(
  messageIds: readonly string[], found: readonly T[], clearedAt: ReadonlyMap<string, string | null>,
): { rows: T[]; gone: string[] } {
  const rows = found.filter(m => !isCleared(m.created_at, clearedAt.get(m.conversation_id)))
  const kept = new Set(rows.map(m => m.id))
  return { rows, gone: messageIds.filter(id => !kept.has(id)) }
}
