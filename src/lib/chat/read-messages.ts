import { getChangesSince, getMessages } from '@/app/(dashboard)/dashboard/chat/actions'

type MessagesResult = Awaited<ReturnType<typeof getMessages>>
type ChangesResult = Awaited<ReturnType<typeof getChangesSince>>

/**
 * Read a page of a chat's messages without waiting in the server-action queue.
 *
 * Server actions go out one at a time, so a chat being opened used to wait for
 * every action already on its way. This asks /api/chat/messages instead (the
 * same getMessages() on the server, see that route) and only falls back to the
 * action when the route cannot answer: an older deployment still serving the
 * page, or a sign-in page coming back instead of JSON.
 */
export async function readMessages(
  conversationId: string,
  cursor: string | null,
  opts?: { opening?: boolean },
): Promise<MessagesResult> {
  try {
    const q = new URLSearchParams({ c: conversationId })
    if (cursor) q.set('before', cursor)
    if (opts?.opening) q.set('opening', '1')
    const res = await fetch(`/api/chat/messages?${q.toString()}`, {
      headers: { 'x-cirqle-read': '1', Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (res.ok && (res.headers.get('content-type') ?? '').includes('application/json')) {
      const body = (await res.json()) as MessagesResult
      if (body && typeof body === 'object' && 'ok' in body) return body
    }
  } catch {
    // Offline, or the route is not there: the action is the old way through.
  }
  return getMessages(conversationId, cursor, opts)
}

/**
 * What changed in a chat after `since` (lib/chat/sync-position), over the same
 * route, with the action as the way through when the route cannot answer.
 */
export async function readChanges(conversationId: string, since: string): Promise<ChangesResult> {
  try {
    const q = new URLSearchParams({ c: conversationId, since })
    const res = await fetch(`/api/chat/messages?${q.toString()}`, {
      headers: { 'x-cirqle-read': '1', Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (res.ok && (res.headers.get('content-type') ?? '').includes('application/json')) {
      const body = (await res.json()) as ChangesResult
      if (body && typeof body === 'object' && 'ok' in body) return body
    }
  } catch {
    // Offline, or the route is not there.
  }
  return getChangesSince(conversationId, since)
}

/**
 * Which chats are worth having ready before they are tapped: the ones with
 * something unread first, then the most recently active. Pure, for tests.
 */
export function chatsToWarm<T extends { id: string; unread: number; lastMessage: { createdAt: string } | null }>(
  conversations: readonly T[],
  have: (id: string) => boolean,
  limit = 4,
): string[] {
  const when = (c: T) => (c.lastMessage ? Date.parse(c.lastMessage.createdAt) || 0 : 0)
  return conversations
    .filter(c => c.lastMessage && !have(c.id))
    .slice()
    .sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || when(b) - when(a))
    .slice(0, limit)
    .map(c => c.id)
}
