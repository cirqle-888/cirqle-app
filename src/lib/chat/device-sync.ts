/**
 * Bring the chats kept on this device up to date without opening them.
 *
 * Used when the connection comes back, when the app returns to the front and
 * when a push says something new arrived (phase 3). For each chat it asks only
 * for what changed after the copy's sync position (lib/chat/sync-position) and
 * lays that over the copy. With no position yet, with too many changes, or
 * before the database has positions, it reads the newest page instead, as a
 * chat being opened would. Nothing is marked read.
 *
 * Browser only; every failure is quiet (the next chance tries again).
 */

import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { isPending } from './merge-messages'
import { pageToStore, readChatPage, saveChatPage } from './message-store'
import { readChanges, readMessages } from './read-messages'
import { applyChanges, askFrom, laterPosition } from './sync-position'

/** Chats being brought up to date right now: never two runs for one chat. */
const running = new Set<string>()

/** Bring one stored chat up to date. True when the copy was changed. */
export async function syncStoredChat(owner: string, conversationId: string): Promise<boolean> {
  const key = `${owner}:${conversationId}`
  if (!owner || !conversationId || running.has(key)) return false
  running.add(key)
  try {
    const page = await readChatPage(owner, conversationId)
    const from = askFrom(page?.syncAt)
    if (page && from) {
      const res = await readChanges(conversationId, from)
      if (res.ok && !res.data.more) {
        if (!res.data.messages.length) {
          await saveChatPage(owner, conversationId, { ...page, syncAt: laterPosition(page.syncAt, res.data.syncAt) })
          return false
        }
        const merged = applyChanges<ChatMessage>(page.messages, res.data.messages)
        const kept = pageToStore(merged, page.cursor, isPending)
        await saveChatPage(owner, conversationId, { ...kept, stars: page.stars, syncAt: laterPosition(page.syncAt, res.data.syncAt) })
        return true
      }
    }
    // No position, too much changed, or the database has no positions yet.
    const res = await readMessages(conversationId, null)
    if (!res.ok) return false
    const kept = pageToStore(res.data.messages, res.data.nextCursor, isPending)
    if (!kept.messages.length) return false
    await saveChatPage(owner, conversationId, { ...kept, stars: page?.stars ?? [], syncAt: res.data.syncAt ?? null })
    return true
  } catch {
    return false
  } finally {
    running.delete(key)
  }
}

/** Bring several stored chats up to date, one after another, at most `limit`. */
export async function syncStoredChats(owner: string, conversationIds: readonly string[], limit = 8): Promise<number> {
  let changed = 0
  for (const id of [...new Set(conversationIds)].slice(0, limit)) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) break
    if (await syncStoredChat(owner, id)) changed++
  }
  return changed
}
