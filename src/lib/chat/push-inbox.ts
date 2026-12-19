/**
 * Chats the Android app fetched while it was closed, taken in by the page.
 *
 * CirqleMessagingService (mobile/native/android/java) fetches a chat's newest
 * messages when its push arrives and keeps the answer in the app's own files.
 * The page takes those answers (CirqleInboxPlugin.take) when it starts and
 * when it comes back to the front, and lays each over the chat's copy on the
 * device (lib/chat/message-store), so the chat opens on the new messages even
 * with no connection. An answer for anyone but the person signed in now is
 * dropped.
 */

import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { capPlugin, isNative } from '@/lib/native'
import { isPending } from './merge-messages'
import { pageToStore, readChatPage, saveChatPage, type StoredChatPage } from './message-store'
import { applyChanges } from './sync-position'

export type FetchedPage = {
  owner: string
  conversationId: string
  messages: ChatMessage[]
  nextCursor: string | null
  syncAt: string
}

/** The page an inbox item holds, when it is a good answer for this person and chat. */
export function readInboxItem(item: { conversationId?: unknown; json?: unknown }, owner: string): FetchedPage | null {
  if (!owner || typeof item.json !== 'string' || typeof item.conversationId !== 'string') return null
  try {
    const body = JSON.parse(item.json) as { ok?: boolean; data?: Partial<FetchedPage> }
    const d = body?.ok ? body.data : null
    if (!d || d.owner !== owner || d.conversationId !== item.conversationId || !Array.isArray(d.messages)) return null
    return {
      owner, conversationId: d.conversationId, messages: d.messages,
      nextCursor: typeof d.nextCursor === 'string' ? d.nextCursor : null,
      syncAt: typeof d.syncAt === 'string' ? d.syncAt : '',
    }
  } catch {
    return null
  }
}

/**
 * The copy to keep: the fetched messages laid over the one already kept. The
 * kept copy's sync position stays: a page of the newest messages says nothing
 * about edits further back. With no copy kept, the page starts one.
 */
export function mergeFetched(kept: StoredChatPage | null, fetched: FetchedPage): { messages: ChatMessage[]; cursor: string | null; stars: string[]; syncAt: string | null } {
  if (!kept) {
    const page = pageToStore(fetched.messages, fetched.nextCursor, isPending)
    return { ...page, stars: [], syncAt: fetched.syncAt || null }
  }
  const page = pageToStore(applyChanges(kept.messages, fetched.messages), kept.cursor, isPending)
  return { ...page, stars: kept.stars, syncAt: kept.syncAt ?? null }
}

/** Sent on window with { conversationIds } when chats fetched while closed were taken in. */
export const INBOX_EVENT = 'cirqle:chat-inbox'

type InboxPlugin = {
  take?: () => Promise<{ items?: { conversationId?: unknown; json?: unknown }[] }>
  clear?: () => Promise<void>
}

/** Take in every chat fetched while the app was closed. Phone app only; quiet on failure. */
export async function takeInbox(owner: string): Promise<number> {
  if (!owner || !isNative()) return 0
  try {
    const res = await capPlugin<InboxPlugin>('CirqleInbox')?.take?.()
    const taken: string[] = []
    for (const item of res?.items ?? []) {
      const fetched = readInboxItem(item, owner)
      if (!fetched || !fetched.messages.length) continue
      const kept = await readChatPage(owner, fetched.conversationId)
      await saveChatPage(owner, fetched.conversationId, mergeFetched(kept, fetched))
      taken.push(fetched.conversationId)
    }
    // An open Chat page shows them too (chat-client listens).
    if (taken.length && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INBOX_EVENT, { detail: { conversationIds: taken } }))
    return taken.length
  } catch {
    return 0
  }
}

/** Sign out: what was fetched for the last person goes too. */
export async function clearInbox(): Promise<void> {
  if (!isNative()) return
  try { await capPlugin<InboxPlugin>('CirqleInbox')?.clear?.() } catch { /* an older app has none */ }
}
