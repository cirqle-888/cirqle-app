import * as db from './db'
import * as files from './files'
import * as sync from './sync'
import type { Me } from './types'

/** Whose phone this is right now, and what stays on it when that changes. */

const read = (key: string): Me | null => {
  try { return JSON.parse(db.kvGet(key) ?? 'null') as Me | null } catch { return null }
}
/** Who is signed in, as far as this phone knows. */
export const remembered = () => read('me')
/** Whose unsent messages are waiting after a refused sign-in. */
const LAST = 'last-me'

/** The server said who this is. Someone else than before: nothing of the last person stays. */
export function isNow(who: Me) {
  const before = remembered() ?? read(LAST)
  if (before && before.employeeId !== who.employeeId) { sync.stop(); db.wipe(); files.forgetAll() }
  db.kvSet('me', JSON.stringify(who))
  sync.setMe(who)
}

/** The person chose to sign out: everything goes, unsent messages too (they were told). */
export function leave() { sync.stop(); db.wipe(); files.forgetAll() }

/**
 * The server refused the sign-in. The chats leave the phone, but what was
 * written and never sent waits for the same person to sign in again.
 */
export function refused() {
  const who = remembered() ?? read(LAST)
  sync.stop()
  db.forgetChats()
  // Kept copies go with the chats. Files waiting to be sent are elsewhere and stay.
  files.forgetAll()
  if (who) db.kvSet(LAST, JSON.stringify(who))
}
