/**
 * Search with no connection (native apps, phase 5: offline search).
 *
 * Chat search asks the server, which searches everything. With no
 * connection that failed and the search box showed nothing. Now the chats
 * kept on this device (lib/chat/message-store) are searched instead: only
 * what this device holds, which is said beside the results.
 *
 * Pure apart from searchKeptChats, which reads the device's copies.
 */

import type { ChatMessage, ChatSearchHit } from '@/app/(dashboard)/dashboard/chat/actions'
import { listChatPages, type StoredChatPage } from './message-store'

/** Most results shown from the device. */
export const OFFLINE_HITS = 50

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** Every word of the query, in any order, anywhere in the text. */
export function matchesQuery(text: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return false
  const hay = fold(text)
  return words.every(w => hay.includes(w))
}

/** A short piece of the text around the first word found. */
export function snippetAround(text: string, query: string, width = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= width) return flat
  const first = fold(query).split(/\s+/).filter(Boolean)[0] ?? ''
  const at = first ? fold(flat).indexOf(first) : -1
  const start = Math.max(0, Math.min(flat.length - width, at - Math.floor(width / 3)))
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + width).trim()}${start + width < flat.length ? '…' : ''}`
}

const searchable = (m: ChatMessage) => (m.deletedAt ? '' : [m.body, ...m.attachments.map(a => a.fileName)].filter(Boolean).join(' '))

/** The messages in these kept chats that match, newest first. */
export function searchPages(pages: readonly Pick<StoredChatPage, 'conversationId' | 'messages'>[], query: string, nameOf: (conversationId: string) => string | null = () => null): ChatSearchHit[] {
  if (fold(query).trim().length < 2) return []
  const hits: ChatSearchHit[] = []
  for (const page of pages) {
    for (const m of page.messages) {
      const text = searchable(m)
      if (!text || !matchesQuery(text, query)) continue
      hits.push({
        messageId: m.id, parentId: m.parentId, conversationId: page.conversationId,
        conversationName: nameOf(page.conversationId), senderName: null, senderCqid: m.senderCqid,
        snippet: snippetAround(text, query), createdAt: m.createdAt,
      })
    }
  }
  hits.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return hits.slice(0, OFFLINE_HITS)
}

/** Search the chats this person keeps on this device. */
export async function searchKeptChats(owner: string, query: string, nameOf?: (conversationId: string) => string | null): Promise<ChatSearchHit[]> {
  return searchPages(await listChatPages(owner), query, nameOf)
}
