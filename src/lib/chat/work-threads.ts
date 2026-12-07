/**
 * Work threads (a task's, request's, plan's or campaign's own chat) filed
 * under their client on the phone's chat list. Pure, so it is tested alone.
 *
 * A client with many requests used to put every request chat in the list as
 * its own row, so the list grew without bound. Now a thread whose client's
 * room is in the list folds under that room: one "3 requests · 1 unread" line,
 * opened in place. Finished work folds further, under "Closed".
 */
import { chatKind, KIND_META, type ListConversation } from './kinds'

/** Statuses that mean the work is over, per kind of record. */
export const WORK_CLOSED = {
  request: ['completed', 'delivered', 'cancelled', 'archived'],
  task: ['done', 'delivered', 'invoiced', 'cancelled'],
} as const

export interface NestableConversation extends ListConversation {
  workClosed?: boolean
  mentionUnread?: number
}

export interface Nested<T> {
  /** The list without the threads that folded under a client room. */
  list: T[]
  /** Client room id → its threads, newest activity first. */
  threadsOf: Map<string, T[]>
  /** Client room id → newest activity across the room and its threads (ISO). */
  activityOf: Map<string, string>
}

const at = (c: ListConversation) => c.lastMessage?.createdAt ?? ''

/**
 * Fold each work thread under its client's room, when that room is in the
 * list and I am in it. A pinned thread stays where I pinned it; a thread whose
 * client has no room here (or a room I am not in) stays a row of its own, so
 * nothing ever becomes unreachable.
 */
export function nestWorkThreads<T extends NestableConversation>(list: readonly T[]): Nested<T> {
  const roomOfClient = new Map<string, T>()
  for (const c of list) {
    if (c.clientId && c.isMember && chatKind(c) === 'client' && !roomOfClient.has(c.clientId)) roomOfClient.set(c.clientId, c)
  }
  const threadsOf = new Map<string, T[]>()
  const activityOf = new Map<string, string>()
  const out: T[] = []
  for (const c of list) {
    const room = c.clientId ? roomOfClient.get(c.clientId) : undefined
    if (room && room.id !== c.id && KIND_META[chatKind(c)].thread && !c.pinned) {
      const arr = threadsOf.get(room.id) ?? []
      arr.push(c)
      threadsOf.set(room.id, arr)
      continue
    }
    out.push(c)
  }
  for (const [roomId, threads] of threadsOf) {
    threads.sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)) || at(b).localeCompare(at(a)))
    const room = out.find(c => c.id === roomId)
    const newest = [room ? at(room) : '', ...threads.map(at)].sort().at(-1) ?? ''
    activityOf.set(roomId, newest)
  }
  return { list: out, threadsOf, activityOf }
}

/** Closed, unless something new arrived there: a new message brings it back. */
export function isClosed(c: NestableConversation): boolean {
  return !!c.workClosed && !(c.isMember && c.unread > 0)
}

/** "3 requests · 1 task", for the folded line under a client room. */
export function threadSummary(threads: readonly NestableConversation[]): string {
  const counts = new Map<string, number>()
  for (const t of threads) {
    if (isClosed(t)) continue
    const label = KIND_META[chatKind(t)].label.toLowerCase()
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const parts = [...counts].map(([label, n]) => `${n} ${label}${n === 1 ? '' : 's'}`)
  const closed = threads.filter(isClosed).length
  if (closed) parts.push(`${closed} closed`)
  return parts.join(' · ')
}
