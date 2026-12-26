/**
 * Work that follows the chat: the part that reads and writes. See work-link
 * for the rules. Server only (it reaches billing and requests).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { requestStatusAfter, taskStatusAfter, type WorkEvent, type WorkRef } from './work-link'

type Admin = SupabaseClient<any, any, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const OPEN_TASK = ['pending', 'in_progress', 'delivered']

const taskLabel = (t: { task_number?: number | null; title?: string | null }) =>
  `${t.task_number ? `#${t.task_number} ` : ''}${(t.title ?? 'Task').slice(0, 80)}`
const requestLabel = (r: { ref_no?: number | null; title?: string | null }) =>
  `${r.ref_no ? `REQ-${String(r.ref_no).padStart(4, '0')} ` : ''}${(r.title ?? 'Request').slice(0, 80)}`

async function taskRef(admin: Admin, taskId: string): Promise<WorkRef | null> {
  const { data } = await admin.from('tasks').select('id, task_number, title, deleted_at').eq('id', taskId).maybeSingle()
  return data && !data.deleted_at ? { kind: 'task', id: data.id, label: taskLabel(data) } : null
}

/** A request stands for its task once it has one. */
async function requestRef(admin: Admin, requestId: string): Promise<WorkRef | null> {
  const { data } = await admin.from('task_requests').select('id, ref_no, title, promoted_task_id').eq('id', requestId).maybeSingle()
  if (!data) return null
  if (data.promoted_task_id) return (await taskRef(admin, data.promoted_task_id)) ?? { kind: 'request', id: data.id, label: requestLabel(data) }
  return { kind: 'request', id: data.id, label: requestLabel(data) }
}

/** A request or plan item that has no task yet. */
export interface Startable { source: 'request' | 'plan'; id: string }

/**
 * Start a request or a plan item the way My Work does: the task is made (and
 * priced, and given to the person) by the same action a card dragged to
 * Working runs, with its own checks — it must be that person's work. Returns
 * the task it now is, or null when My Work would not let them start it.
 */
export async function startAsTask(admin: Admin, what: Startable): Promise<WorkRef | null> {
  try {
    const { moveMyWork } = await import('@/app/(dashboard)/dashboard/my-work/actions')
    const res = await moveMyWork(what.id, 'working', what.source)
    if (!res.ok) return null
    if (what.source === 'plan') {
      const { data: item } = await admin.from('social_calendar_items').select('task_id').eq('id', what.id).maybeSingle()
      return item?.task_id ? await taskRef(admin, item.task_id) : null
    }
    const ref = await requestRef(admin, what.id)
    return ref?.kind === 'task' ? ref : null
  } catch { return null }
}

/** The work a conversation is the discussion of, if any. */
export async function workOfConversation(admin: Admin, conversationId: string): Promise<{
  ref: WorkRef | null; clientId: string | null; entity: boolean
  /** Work with no task yet: starting it is what makes the task (see startAsTask). */
  startable?: Startable | null
}> {
  const { data: conv } = await admin.from('conversations')
    .select('id, client_id, task_id, request_id, plan_item_id').eq('id', conversationId).maybeSingle()
  if (!conv) return { ref: null, clientId: null, entity: false }
  if (conv.task_id) return { ref: await taskRef(admin, conv.task_id), clientId: conv.client_id ?? null, entity: true }
  if (conv.request_id) {
    const ref = await requestRef(admin, conv.request_id)
    return { ref, clientId: conv.client_id ?? null, entity: true, startable: ref?.kind === 'request' ? { source: 'request', id: conv.request_id } : null }
  }
  if (conv.plan_item_id) {
    const { data: item } = await admin.from('social_calendar_items').select('task_id, request_id').eq('id', conv.plan_item_id).maybeSingle()
    const ref = item?.task_id ? await taskRef(admin, item.task_id) : item?.request_id ? await requestRef(admin, item.request_id) : null
    const startable: Startable | null = !item ? null
      : !item.task_id && !item.request_id ? { source: 'plan', id: conv.plan_item_id }
        : ref?.kind === 'request' ? { source: 'request', id: item.request_id } : null
    return { ref, clientId: conv.client_id ?? null, entity: true, startable }
  }
  return { ref: null, clientId: conv.client_id ?? null, entity: false }
}

/**
 * The work a file sent by `senderId` in this conversation is about. In a
 * client's main room that is the sender's one open task for the client;
 * with none or several it is null and nothing is guessed.
 */
export async function workForNewFile(admin: Admin, conversationId: string, senderId: string): Promise<WorkRef | null> {
  return (await workForFile(admin, conversationId, senderId)).ref
}

/** The same, also saying whether finding it is what started it (a plan item or request that became a task just now). */
export async function workForFile(admin: Admin, conversationId: string, senderId: string): Promise<{ ref: WorkRef | null; justStarted: boolean }> {
  const ref = (r: WorkRef | null, justStarted = false) => ({ ref: r, justStarted })
  try {
    const found = await workOfConversation(admin, conversationId)
    // A plan item or request with no task yet: the first file is the start,
    // and starting is what turns it into a task.
    if (found.startable) {
      const made = await startAsTask(admin, found.startable)
      return made ? ref(made, true) : ref(found.ref)
    }
    if (found.ref || found.entity || !found.clientId) return ref(found.ref)
    const { data: mine } = await admin.from('task_assignments').select('task_id').eq('employee_id', senderId)
    const ids = [...new Set((mine ?? []).map(r => r.task_id as string))].slice(0, 500)
    if (ids.length === 0) return ref(null)
    const { data: open } = await admin.from('tasks').select('id, task_number, title')
      .in('id', ids).eq('client_id', found.clientId).is('deleted_at', null).in('status', OPEN_TASK).limit(2)
    return ref(open?.length === 1 ? { kind: 'task', id: open[0].id, label: taskLabel(open[0]) } : null)
  } catch { return ref(null) }
}

export interface WorkMove { from: string; to: string }

/** Move the work for an event. Null when the event changes nothing (or the save lost a race). */
export async function applyWorkEvent(admin: Admin, ref: WorkRef, event: WorkEvent, actor: { employeeId: string; cqid: string }): Promise<WorkMove | null> {
  try {
    if (ref.kind === 'task') {
      const { data: task } = await admin.from('tasks').select('task_number, status, deleted_at').eq('id', ref.id).maybeSingle()
      if (!task || task.deleted_at) return null
      const to = taskStatusAfter(event, String(task.status))
      if (!to) return null
      return (await moveTask(admin, ref.id, to, actor)) ? { from: String(task.status), to } : null
    }
    const { data: req } = await admin.from('task_requests').select('status').eq('id', ref.id).maybeSingle()
    if (!req) return null
    const to = requestStatusAfter(event, String(req.status))
    if (!to) return null
    const { setRequestStatus } = await import('@/lib/requests/core')
    const ok = await setRequestStatus(admin, ref.id, to as never, { type: 'admin', id: actor.employeeId, label: actor.cqid })
    return ok ? { from: String(req.status), to } : null
  } catch { return null }
}

/**
 * "Needs changes" on a file in chat counts one revision round on the request
 * behind the work (request_revisions), the same list the client's own change
 * requests go to. A task finds its request through promoted_task_id; work
 * with no request is not counted. Never throws: the decision stands either way.
 */
export async function logChatRevision(admin: Admin, ref: WorkRef, note: string | null | undefined, actor: { cqid: string }): Promise<boolean> {
  try {
    let requestId: string | null = ref.kind === 'task' ? null : ref.id
    if (ref.kind === 'task') {
      const { data } = await admin.from('task_requests').select('id').eq('promoted_task_id', ref.id).limit(1).maybeSingle()
      requestId = (data as { id?: string } | null)?.id ?? null
    }
    if (!requestId) return false
    const text = (note ?? '').trim()
    const { error } = await admin.from('request_revisions').insert({
      request_id: requestId,
      requested_by_type: 'admin',
      note: `${actor.cqid} asked for changes in chat${text ? `: ${text}` : ''}`.slice(0, 1000),
    })
    return !error
  } catch { return false }
}

/** Set a task's status with every follow-up the Tasks page runs (invoices, derived billing, the linked request). */
export async function moveTask(admin: Admin, taskId: string, to: string, actor: { employeeId: string }): Promise<boolean> {
  const { data: task } = await admin.from('tasks').select('task_number').eq('id', taskId).maybeSingle()
  if (!task?.task_number) return false
  const { setTaskStatus } = await import('@/lib/mcp/ops-actions')
  const res = await setTaskStatus(admin, task.task_number, to, { actorId: actor.employeeId, via: 'chat' })
  return res.ok
}

/** Put a move back (a decision was withdrawn), only if nothing else has moved the work since. */
export async function undoWorkMove(admin: Admin, ref: WorkRef, move: WorkMove, actor: { employeeId: string; cqid: string }): Promise<void> {
  try {
    if (ref.kind === 'task') {
      const { data: task } = await admin.from('tasks').select('status').eq('id', ref.id).maybeSingle()
      if (task?.status === move.to) await moveTask(admin, ref.id, move.from, actor)
      return
    }
    const { data: req } = await admin.from('task_requests').select('status').eq('id', ref.id).maybeSingle()
    if (req?.status !== move.to) return
    const { setRequestStatus } = await import('@/lib/requests/core')
    await setRequestStatus(admin, ref.id, move.from as never, { type: 'admin', id: actor.employeeId, label: actor.cqid })
  } catch { /* the status stays; it can be set by hand */ }
}
