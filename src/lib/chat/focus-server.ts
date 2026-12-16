/**
 * Focus (see ./focus): the part that reads and writes. Server only.
 *
 * The sender's device says which work the chat is on (it reads that from the
 * messages); this checks the claim before a message is tagged, switches the
 * focus when the message names another task, and keeps the copy in the work's
 * own discussion.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { canHoldFocus, focusStartLine, taskNumbersIn, type FocusRef } from './focus'
import { WORK_THREAD_TYPES, isUuid } from './work-thread'

type Admin = SupabaseClient<any, any, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export interface FocusRoom { id: string; type?: string | null; client_id?: string | null }

interface ThreadRow { id: string; type: string; name: string | null; client_id: string | null; archived_at: string | null; deleted_at: string | null }

const THREAD_COLUMNS = 'id, type, name, client_id, archived_at, deleted_at'

const usable = (room: FocusRoom, thread: ThreadRow | null | undefined): thread is ThreadRow =>
  !!thread && !thread.archived_at && !thread.deleted_at
  && (WORK_THREAD_TYPES as readonly string[]).includes(thread.type)
  && !!room.client_id && thread.client_id === room.client_id

const refOf = (thread: ThreadRow): FocusRef => ({ threadId: thread.id, label: (thread.name || 'this work').slice(0, 120) })

/** The work chat as a focus, when it is live work of the room's own client. Null otherwise. */
export async function focusForThread(admin: Admin, room: FocusRoom, threadId: string | null | undefined): Promise<FocusRef | null> {
  if (!threadId || !isUuid(threadId) || !canHoldFocus({ type: room.type, clientId: room.client_id })) return null
  try {
    const { data } = await admin.from('conversations').select(THREAD_COLUMNS).eq('id', threadId).maybeSingle()
    return usable(room, data as ThreadRow | null) ? refOf(data as ThreadRow) : null
  } catch { return null }
}

/**
 * The focus a message goes under. The one the device named, unless the words
 * name another of this client's tasks as "#456" and that task has a
 * discussion: then that one, and `switched` says the room should be told.
 */
export async function focusForMessage(admin: Admin, room: FocusRoom, threadId: string | null | undefined, text: string): Promise<{ focus: FocusRef; switched: boolean } | null> {
  const focus = await focusForThread(admin, room, threadId)
  if (!focus) return null
  const numbers = taskNumbersIn(text)
  if (!numbers.length) return { focus, switched: false }
  try {
    const { data: tasks } = await admin.from('tasks').select('id, task_number')
      .eq('client_id', room.client_id as string).in('task_number', numbers).is('deleted_at', null)
    const ids = (tasks ?? []).map(t => t.id as string)
    if (!ids.length) return { focus, switched: false }
    const { data: threads } = await admin.from('conversations').select(`${THREAD_COLUMNS}, task_id`).in('task_id', ids)
    const live = ((threads ?? []) as (ThreadRow & { task_id: string })[]).filter(t => usable(room, t))
    // Already talking about one of the tasks named: nothing changes.
    if (!live.length || live.some(t => t.id === focus.threadId)) return { focus, switched: false }
    // The first task named, in the order it was written.
    const order = (tasks ?? []).slice().sort((a, b) => numbers.indexOf(a.task_number as number) - numbers.indexOf(b.task_number as number))
    const next = order.map(t => live.find(l => l.task_id === t.id)).find(Boolean)
    return next ? { focus: refOf(next), switched: true } : { focus, switched: false }
  } catch { return { focus, switched: false } }
}

/** Tell the room the focus is now this work (a system line; the band on every device follows it). */
export async function sayFocusStarted(admin: Admin, roomId: string, by: { employeeId: string; cqid: string }, focus: FocusRef): Promise<boolean> {
  const { error } = await admin.from('messages').insert({
    conversation_id: roomId, sender_id: by.employeeId, kind: 'system',
    body: focusStartLine(by.cqid, focus.label), metadata: { focusEvent: 'start', focus },
  })
  return !error
}

/**
 * Keep a copy of a message in the work's own discussion. A file or voice note
 * points at the same stored file: nothing is uploaded again. The copy's id was
 * chosen before the message was written (metadata.focus.mirrorId), so the same
 * send arriving twice still leaves one copy.
 */
export async function mirrorToFocus(admin: Admin, input: {
  focus: FocusRef; mirrorId: string; roomId: string; messageId: string; senderId: string
  body: string; kind: 'text' | 'file' | 'voice'; metadata?: Record<string, unknown>
}): Promise<void> {
  try {
    const metadata: Record<string, unknown> = { focusFrom: { conversationId: input.roomId, messageId: input.messageId } }
    for (const key of ['durationMs', 'peaks', 'mentions']) {
      if (input.metadata?.[key] !== undefined) metadata[key] = input.metadata[key]
    }
    const { error } = await admin.from('messages').insert({
      id: input.mirrorId, conversation_id: input.focus.threadId, sender_id: input.senderId,
      body: input.body, kind: input.kind, metadata,
    })
    if (error) return   // 23505: this copy is already there
    if (input.kind === 'text') return
    const { data: files } = await admin.from('message_attachments')
      .select('storage_path, file_name, mime_type, size_bytes, original_storage_path, original_size_bytes, width, height')
      .eq('message_id', input.messageId)
    if (!files?.length) {
      // A file bubble with no file is an empty bubble: take the copy back.
      await admin.from('messages').delete().eq('id', input.mirrorId)
      return
    }
    await admin.from('message_attachments').insert(files.map(a => ({ ...a, message_id: input.mirrorId })))
  } catch { /* the message itself was sent; the copy is a convenience */ }
}

/** The id of the copy a message has in its work's discussion, if any. */
export function mirrorIdOf(metadata: unknown): string | null {
  const id = (metadata as { focus?: { mirrorId?: unknown } } | null | undefined)?.focus?.mirrorId
  return typeof id === 'string' && isUuid(id) ? id : null
}

/** The copy follows its message: deleted with it, reworded with it. Only ever touches a row that is that copy. */
export async function syncMirror(admin: Admin, messageId: string, metadata: unknown, change: { deleted: true } | { body: string }): Promise<void> {
  const mirrorId = mirrorIdOf(metadata)
  if (!mirrorId) return
  try {
    const now = new Date().toISOString()
    const update = 'deleted' in change ? { deleted_at: now, body: '' } : { body: change.body, edited_at: now }
    await admin.from('messages').update(update).eq('id', mirrorId).eq('metadata->focusFrom->>messageId', messageId)
  } catch { /* the copy keeps its old words; nothing else depends on it */ }
}
