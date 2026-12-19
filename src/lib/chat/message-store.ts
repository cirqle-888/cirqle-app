/**
 * The last messages of each chat, kept on this device.
 *
 * WHY: a messenger shows what it already has. Without this a chat opened
 * after a restart is blank until the server answers, and with no connection
 * it stays blank. With it, a chat opens at once on what was last seen and is
 * brought up to date underneath; offline, what was last seen is still there.
 *
 * It is the same messages the person was already shown, stored only in their
 * own browser / app storage, under their own id:
 *   · one person's messages are never shown to another (the key carries the
 *     id, and saving removes anyone else's),
 *   · chats the server no longer lists for them are removed,
 *   · signing out removes everything,
 *   · a chat is dropped after 30 days unused.
 * It is a picture to show while the real page loads — never the truth. The
 * server still decides what can be opened.
 *
 * Every function is safe to call anywhere: without IndexedDB (private
 * windows, old webviews, the server) they do nothing and never throw.
 */

import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'

const DB_NAME = 'cirqle-chat'
const STORE = 'pages'
/** A chat's latest page: what one screen and a little scrolling needs. */
export const STORED_PAGE = 50
export const STORED_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export interface StoredChatPage {
  key: string
  owner: string
  conversationId: string
  at: number
  messages: ChatMessage[]
  cursor: string | null
  stars: string[]
  /** When this copy was last brought up to date by the server (lib/chat/sync-position). */
  syncAt?: string | null
}

const keyOf = (owner: string, conversationId: string) => `${owner}:${conversationId}`

/**
 * What is worth keeping of a chat: saved messages only (nothing still being
 * sent), the latest page. `cursor` is kept only when no message was cut off
 * the front, so "load older" continues from the right place.
 */
export function pageToStore(
  messages: readonly ChatMessage[], cursor: string | null, isPending: (id: string) => boolean,
): { messages: ChatMessage[]; cursor: string | null } {
  const saved = messages.filter(m => !isPending(m.id))
  if (saved.length <= STORED_PAGE) return { messages: saved, cursor }
  const kept = saved.slice(-STORED_PAGE)
  // The front was cut: older messages start before the first one kept.
  return { messages: kept, cursor: kept[0]?.createdAt ?? cursor }
}

/** Is a stored page still worth showing? */
export function isFresh(page: Pick<StoredChatPage, 'at'> | null | undefined, now: number = Date.now()): boolean {
  return !!page && typeof page.at === 'number' && now - page.at < STORED_MAX_AGE_MS
}

function open(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return }
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch { resolve(null) }
  })
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> {
  return open().then(db => new Promise<T | null>(resolve => {
    if (!db) { resolve(null); return }
    try {
      const tx = db.transaction(STORE, mode)
      const req = work(tx.objectStore(STORE))
      tx.oncomplete = () => { db.close(); resolve(req ? (req.result as T) ?? null : null) }
      tx.onerror = tx.onabort = () => { db.close(); resolve(null) }
    } catch { try { db.close() } catch { /* already closed */ } resolve(null) }
  }))
}

/** Keep this chat's latest page for this person. */
export function saveChatPage(
  owner: string, conversationId: string,
  page: { messages: ChatMessage[]; cursor: string | null; stars?: string[]; syncAt?: string | null },
  now: number = Date.now(),
): Promise<void> {
  if (!owner || !conversationId) return Promise.resolve()
  const row: StoredChatPage = {
    key: keyOf(owner, conversationId), owner, conversationId, at: now,
    messages: page.messages, cursor: page.cursor, stars: page.stars ?? [], syncAt: page.syncAt ?? null,
  }
  return run('readwrite', store => { store.put(row) }).then(() => undefined)
}

/** The page kept for this chat, or null when there is none worth showing. */
export function readChatPage(owner: string, conversationId: string, now: number = Date.now()): Promise<StoredChatPage | null> {
  if (!owner || !conversationId) return Promise.resolve(null)
  return run<StoredChatPage | undefined>('readonly', store => store.get(keyOf(owner, conversationId)))
    .then(page => (page && page.owner === owner && isFresh(page, now) && Array.isArray(page.messages) ? page : null))
}

/** Every chat page kept for this person (for search with no connection). */
export function listChatPages(owner: string, now: number = Date.now()): Promise<StoredChatPage[]> {
  if (!owner) return Promise.resolve([])
  const out: StoredChatPage[] = []
  return run('readonly', store => {
    const cursorReq = store.openCursor()
    cursorReq.onsuccess = () => {
      const cur = cursorReq.result
      if (!cur) return
      const page = cur.value as StoredChatPage
      if (page.owner === owner && isFresh(page, now) && Array.isArray(page.messages)) out.push(page)
      cur.continue()
    }
  }).then(() => out)
}

/** Forget one chat (cleared, deleted, or left). */
export function dropChatPage(owner: string, conversationId: string): Promise<void> {
  if (!owner || !conversationId) return Promise.resolve()
  return run('readwrite', store => { store.delete(keyOf(owner, conversationId)) }).then(() => undefined)
}

/**
 * Keep only this person's pages for the chats the server still lists for
 * them: anyone else's, chats they are no longer in, and stale ones go.
 */
export function pruneChatPages(owner: string, keepConversationIds: Iterable<string>, now: number = Date.now()): Promise<void> {
  const keep = new Set(keepConversationIds)
  return run('readwrite', store => {
    const cursorReq = store.openCursor()
    cursorReq.onsuccess = () => {
      const cur = cursorReq.result
      if (!cur) return
      const page = cur.value as StoredChatPage
      if (page.owner !== owner || !keep.has(page.conversationId) || !isFresh(page, now)) cur.delete()
      cur.continue()
    }
  }).then(() => undefined)
}

/** Remove every stored message — on sign-out. */
export function clearChatPages(): Promise<void> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(); return }
      const req = indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = req.onerror = req.onblocked = () => resolve()
    } catch { resolve() }
  })
}
