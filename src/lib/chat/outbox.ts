/**
 * Messages written with no connection, kept on this device until they can go.
 *
 * WHY: a messenger takes the message when it is written, not when the network
 * agrees. A text or a voice note sent offline stays in its chat with the
 * "sending" clock and goes by itself once the connection is back — also after
 * the app was closed in between.
 *
 * Each entry carries the id the message will have (the same id the server
 * uses to store a message once however often it is sent), so sending it again
 * after a lost answer never makes a double. Entries belong to the person who
 * wrote them; signing out removes them with the rest of the chat storage.
 */

import type { ChatMessage } from '@/app/(dashboard)/dashboard/chat/actions'
import { isNetworkError } from '@/lib/errors/network'
import { OUTBOX_STORE, runStore } from './message-store'

interface OutboxBase {
  /** The message's id (text) or a local id (voice). */
  id: string
  owner: string
  conversationId: string
  createdAt: string
  replyToId: string | null
}
export interface OutboxText extends OutboxBase {
  kind: 'text'
  body: string
  urgent: boolean
  /** The bubble as it was shown, to draw it again when the chat is opened. */
  bubble: ChatMessage
}
export interface OutboxVoice extends OutboxBase {
  kind: 'voice'
  blob: Blob
  durationMs: number
  peaks: number[]
  mimeType: string
}
export type OutboxEntry = OutboxText | OutboxVoice

/** More than this waiting is a device that has been offline too long to trust. */
export const OUTBOX_MAX = 200

/** Did this fail for lack of a connection (so it is worth keeping to send later)? */
export function failedOffline(error: unknown, online: boolean = typeof navigator === 'undefined' ? true : navigator.onLine !== false): boolean {
  return !online || isNetworkError(error)
}

/** Oldest first: messages go out in the order they were written. */
export function inSendOrder<T extends { createdAt: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
}

/** The waiting text bubbles of one chat that are not on screen yet. */
export function waitingBubbles(entries: readonly OutboxEntry[], conversationId: string, shownIds: ReadonlySet<string>): ChatMessage[] {
  return inSendOrder(entries)
    .filter((e): e is OutboxText => e.kind === 'text' && e.conversationId === conversationId && !shownIds.has(e.bubble.id))
    .map(e => e.bubble)
}

export async function queueOutbox(entry: OutboxEntry): Promise<boolean> {
  const all = await listOutbox(entry.owner)
  if (all.length >= OUTBOX_MAX) return false
  let stored = false
  await runStore(OUTBOX_STORE, 'readwrite', store => { store.put(entry); stored = true })
  return stored && (await listOutbox(entry.owner)).some(e => e.id === entry.id)
}

/** This person's waiting messages, oldest first. */
export async function listOutbox(owner: string): Promise<OutboxEntry[]> {
  if (!owner) return []
  const all = await runStore<OutboxEntry[]>(OUTBOX_STORE, 'readonly', store => store.getAll() as IDBRequest<OutboxEntry[]>)
  return inSendOrder((all ?? []).filter(e => e && e.owner === owner))
}

export function removeOutbox(id: string): Promise<void> {
  return runStore(OUTBOX_STORE, 'readwrite', store => { store.delete(id) }).then(() => undefined)
}
