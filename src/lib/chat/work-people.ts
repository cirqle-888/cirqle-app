import 'server-only'

/**
 * The people a piece of work belongs to — for the discussion room of a task,
 * a request or a planned post. That room is joined by whoever opens it, so
 * the person the work is assigned to is often not in it yet, and could not be
 * @mentioned. These people can be: a mention brings them into the room
 * (and alerts them), the way Slack invites someone you mention.
 *
 * Only people tied to the work itself count — its assignees and whoever
 * created it — never anyone else, so a mention cannot pull an unrelated
 * person into a client's discussion.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, any, any>

export interface WorkRoom {
  type?: string | null
  task_id?: string | null
  request_id?: string | null
  plan_item_id?: string | null
}

const WORK_ROOM_TYPES = new Set(['task', 'request', 'plan_item'])

/** Does this room belong to a piece of work (and so have work people)? */
export function isWorkRoom(conv: WorkRoom | null | undefined): boolean {
  return !!conv && WORK_ROOM_TYPES.has(conv.type ?? '') && !!(conv.task_id || conv.request_id || conv.plan_item_id)
}

async function ids(q: PromiseLike<{ data: unknown; error: unknown }>, cols: string[]): Promise<string[]> {
  try {
    const { data, error } = await q
    if (error || !data) return []
    const rows = (Array.isArray(data) ? data : [data]) as Record<string, unknown>[]
    return rows.flatMap(r => cols.map(c => r[c])).filter((v): v is string => typeof v === 'string' && v.length > 0)
  } catch { return [] }
}

/** Employee ids of the work's assignees and creators. A table or column that is missing just adds nobody. */
export async function workPeopleIds(admin: Admin, conv: WorkRoom): Promise<string[]> {
  if (!isWorkRoom(conv)) return []
  const lists = await Promise.all([
    conv.task_id ? ids(admin.from('task_assignments').select('employee_id').eq('task_id', conv.task_id), ['employee_id']) : [],
    conv.task_id ? ids(admin.from('tasks').select('created_by').eq('id', conv.task_id).maybeSingle(), ['created_by']) : [],
    conv.request_id ? ids(admin.from('task_requests').select('assigned_employee_id, created_by').eq('id', conv.request_id).maybeSingle(), ['assigned_employee_id', 'created_by']) : [],
    conv.plan_item_id ? ids(admin.from('social_calendar_items').select('assigned_employee_id').eq('id', conv.plan_item_id).maybeSingle(), ['assigned_employee_id']) : [],
  ])
  return [...new Set(lists.flat())]
}

/** Work people who are not in the room yet, with their CQIDs (no names: the browser masks as it may). */
export async function workPeopleOutside(
  admin: Admin, conv: WorkRoom, memberIds: string[],
): Promise<{ employeeId: string; cqid: string }[]> {
  const outside = (await workPeopleIds(admin, conv)).filter(id => !memberIds.includes(id))
  if (!outside.length) return []
  const { data } = await admin.from('employees').select('id, cqid').in('id', outside)
  return ((data ?? []) as { id: string; cqid: string | null }[])
    .filter(e => e.cqid)
    .map(e => ({ employeeId: e.id, cqid: e.cqid as string }))
}
