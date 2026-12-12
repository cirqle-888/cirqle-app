/**
 * The chat list as it was last seen, kept on this device.
 *
 * WHY: the list is the first thing the app shows, and reading it from the
 * server is the slowest part of opening the app. A messenger shows the list
 * it already has and brings it up to date underneath; this is that copy.
 *
 * It is the same list the person was already looking at, stored only in
 * their own browser / app storage, under their own id:
 *   · one person's list is never shown to another (the key carries the id,
 *     and writing a list removes anyone else's),
 *   · signing out removes it,
 *   · it is dropped after a week unused.
 * It is a picture to show while the real list loads — never the truth. The
 * server still decides what can be opened.
 */

import type { ChatConversation } from '@/app/(dashboard)/dashboard/chat/actions'

const PREFIX = 'cirqle.chat.list.v1.'
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** More than this is a longer list than a first screen needs. */
const MAX_CHATS = 400

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

function device(): Store | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

function keysOf(store: Store): string[] {
  const keys: string[] = []
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i)
    if (k && k.startsWith(PREFIX)) keys.push(k)
  }
  return keys
}

/** The saved list for this person, or null when there is none worth showing. */
export function readChatList(employeeId: string, now: number = Date.now(), store: Store | null = device()): ChatConversation[] | null {
  if (!store || !employeeId) return null
  try {
    const raw = store.getItem(PREFIX + employeeId)
    if (!raw) return null
    const saved = JSON.parse(raw) as { at?: unknown; list?: unknown }
    if (typeof saved.at !== 'number' || !(now - saved.at < MAX_AGE_MS)) return null
    if (!Array.isArray(saved.list) || saved.list.length === 0) return null
    const list = saved.list.filter((c): c is ChatConversation =>
      !!c && typeof c.id === 'string' && typeof c.type === 'string' && Array.isArray(c.members))
    return list.length ? list : null
  } catch {
    return null
  }
}

/** Keep this person's list, and nobody else's. Never throws. */
export function writeChatList(employeeId: string, list: readonly ChatConversation[], now: number = Date.now(), store: Store | null = device()): void {
  if (!store || !employeeId) return
  const key = PREFIX + employeeId
  try {
    for (const k of keysOf(store)) if (k !== key) store.removeItem(k)
    if (list.length === 0) { store.removeItem(key); return }
    store.setItem(key, JSON.stringify({ at: now, list: list.slice(0, MAX_CHATS) }))
  } catch {
    // Storage full or blocked: better no copy than half of one.
    try { store.removeItem(key) } catch { /* nothing to do */ }
  }
}

/** Remove every saved list — on sign-out. */
export function clearChatLists(store: Store | null = device()): void {
  if (!store) return
  try { for (const k of keysOf(store)) store.removeItem(k) } catch { /* nothing to do */ }
}
