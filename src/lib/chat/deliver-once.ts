/**
 * "Delivered" is marked once per person, not once per open tab.
 *
 * Every tab hears the same new message and each used to tell the server
 * "delivered" — three tabs, three identical server calls (about ten database
 * requests each). The server marks everything in the chat up to the moment it
 * is asked, so one call made AFTER the message arrived covers every tab.
 *
 * A tab about to call leaves a note (shared by the tabs of one browser) saying
 * when; a tab that finds a note newer than its own newest message has nothing
 * left to say. Two tabs deciding in the same instant may both call — that is
 * the old behaviour, never a missed tick. With no shared storage (private
 * mode), every tab calls, as before.
 */
const PREFIX = 'cirqle:chat-delivered:'

type Store = Pick<Storage, 'getItem' | 'setItem'>

/** Should this tab report `conversationId` as delivered? `heardAt` = when its newest message arrived here. */
export function claimDelivery(conversationId: string, heardAt: number, now: number = Date.now(), store?: Store | null): boolean {
  let s: Store | null | undefined = store
  if (s === undefined) {
    try { s = typeof window === 'undefined' ? null : window.localStorage } catch { s = null }
  }
  if (!s) return true
  try {
    const noted = Number(s.getItem(PREFIX + conversationId))
    // Another tab began its call after my message arrived (and not in some
    // other session long ago, nor "in the future" by a changed clock).
    if (Number.isFinite(noted) && noted >= heardAt && noted <= now) return false
    s.setItem(PREFIX + conversationId, String(now))
    return true
  } catch { return true }
}

/** Tabs wait a slightly different time before reporting, so they do not all decide at once. */
export const deliveryJitterMs = (random: () => number = Math.random) => Math.floor(random() * 300)

// ── "Everything up to here is already marked" ───────────────────────────────
// The all-chats call (made when the app opens or comes back to the front) used
// to read the newest 500 messages of the last 7 days every time, to mark them
// delivered again. The browser now remembers when that last succeeded and the
// server reads only what is newer — usually nothing.

const ALL_PREFIX = 'cirqle:chat-delivered-all:'
/** Re-read this much before the remembered moment: clocks differ a little. */
export const DELIVERED_OVERLAP_MS = 10 * 60_000

function browserStore(store?: Store | null): Store | null {
  if (store !== undefined) return store
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

/** A full week is still read this often: a chat I was added to since then brings older messages with it. */
export const FULL_READ_EVERY_MS = 6 * 3600_000

/** Remembered as "<last success>|<last full-week success>". */
function readNote(employeeId: string, store?: Store | null): { at: number; fullAt: number } {
  const [at, fullAt] = String(browserStore(store)?.getItem(ALL_PREFIX + employeeId) ?? '').split('|').map(Number)
  return { at: Number.isFinite(at) ? at : 0, fullAt: Number.isFinite(fullAt) ? fullAt : 0 }
}

/** ISO time to read from, or undefined for "the full week" (first run, another person, every six hours, no storage). */
export function deliveredSince(employeeId: string, now: number = Date.now(), store?: Store | null): string | undefined {
  try {
    const { at, fullAt } = readNote(employeeId, store)
    if (at <= 0 || at > now || fullAt <= 0 || fullAt > now || now - fullAt >= FULL_READ_EVERY_MS) return undefined
    return new Date(at - DELIVERED_OVERLAP_MS).toISOString()
  } catch { return undefined }
}

/** Call only after the all-chats call succeeded. `startedAt` = when it was sent; `since` = what it was sent with. */
export function noteDeliveredAll(employeeId: string, startedAt: number, since?: string, store?: Store | null): void {
  try {
    const fullAt = since === undefined ? startedAt : readNote(employeeId, store).fullAt
    browserStore(store)?.setItem(ALL_PREFIX + employeeId, `${startedAt}|${fullAt}`)
  } catch { /* no storage: full read next time */ }
}

/**
 * Back in front after `hiddenForMs`: is the all-chats call needed? Not after a
 * short look elsewhere — the live connection was up the whole time and every
 * message that arrived was reported as it came. After a longer absence the
 * connection may have slept, so ask.
 */
export const SHORT_ABSENCE_MS = 30_000
export const needsDeliveryCatchUp = (hiddenForMs: number) => hiddenForMs >= SHORT_ABSENCE_MS
