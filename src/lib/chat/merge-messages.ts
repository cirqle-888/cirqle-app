/**
 * Joining the server's newest page of a chat with what is already on screen.
 *
 * Two things used to go wrong here. A chat being opened put the server's page
 * in place of everything on screen, so a message that arrived live while that
 * request was on its way vanished until the chat was opened again. And nothing
 * asked the server what had been missed after the connection dropped (a phone
 * asleep, Wi-Fi to mobile data, a laptop lid): the chat silently stopped at
 * the last message it had seen.
 *
 * Pure, so the rules can be tested without a browser.
 */

export type Mergeable = { id: string; createdAt: string }

/** A message of mine that is shown before the server has answered. */
export const PENDING_PREFIX = 'tmp-'
export const isPending = (id: string): boolean => id.startsWith(PENDING_PREFIX)
/** The id a pending message will have once it is saved (the client chose it). */
export const savedIdOf = (id: string): string => (isPending(id) ? id.slice(PENDING_PREFIX.length) : id)

/** Does the server's page share a message with what is on screen? */
export function overlaps(shown: readonly Mergeable[], fresh: readonly Mergeable[]): boolean {
  if (!shown.length || !fresh.length) return false
  const ids = new Set(fresh.map(m => m.id))
  return shown.some(m => ids.has(m.id))
}

/**
 * The newest page from the server, joined with the rows on screen.
 *
 *  - the server's page is the truth for the stretch of time it covers;
 *  - a row newer than the page's last one arrived after the server answered,
 *    so it stays, after the page; so does a row the caller saw arrive while
 *    the request was on its way (its id is in `liveIds`);
 *  - a row of mine still being sent stays last — unless the page already has
 *    it saved, in which case the saved copy is enough;
 *  - earlier rows (older pages loaded by scrolling up) stay only when the
 *    caller says so: it does when the page overlaps what is shown, so there is
 *    no hole between the two.
 */
export function mergeLatestPage<T extends Mergeable>(
  shown: readonly T[],
  fresh: readonly T[],
  opts: { liveIds?: ReadonlySet<string>; keepOlder?: boolean } = {},
): T[] {
  const freshIds = new Set(fresh.map(m => m.id))
  const first = fresh[0]?.createdAt
  const last = fresh[fresh.length - 1]?.createdAt
  const older: T[] = []
  const live: T[] = []
  const pending: T[] = []
  for (const m of shown) {
    if (isPending(m.id)) {
      if (!freshIds.has(savedIdOf(m.id))) pending.push(m)
      continue
    }
    if (freshIds.has(m.id)) continue
    if (opts.liveIds?.has(m.id) || (last !== undefined && m.createdAt > last)) { live.push(m); continue }
    if (opts.keepOlder && first !== undefined && m.createdAt < first) older.push(m)
  }
  live.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return [...older, ...fresh, ...live, ...pending]
}

/**
 * A row saved by the server takes the place of its pending twin or of an
 * earlier copy of itself, wherever that sits; otherwise it joins the end.
 * Never two rows with one id.
 */
export function settleMessage<T extends Mergeable>(list: readonly T[], saved: T): T[] {
  const pendingId = PENDING_PREFIX + saved.id
  let placed = false
  const out: T[] = []
  for (const m of list) {
    if (m.id === saved.id || m.id === pendingId) {
      if (!placed) { out.push(saved); placed = true }
      continue
    }
    out.push(m)
  }
  if (!placed) out.push(saved)
  return out
}

/** Keep the rows a phone can scroll smoothly: the newest `keep`, once the list has grown past `limit`. */
export function trimToLatest<T>(list: readonly T[], limit: number, keep: number): T[] | null {
  return list.length > limit ? list.slice(-keep) : null
}
