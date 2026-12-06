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

/** A room the work's department team is kept in: a task, request or post room, or a month plan's room. */
export interface TeamRoom extends WorkRoom {
  plan_id?: string | null
}

const isUuidish = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)

/**
 * The departments a piece of work belongs to. A department is a service
 * category, and work names its service: a task, a request and a planned post
 * each have one; a month plan is every service its posts use.
 */
export async function workDepartmentIds(admin: Admin, room: TeamRoom): Promise<string[]> {
  const serviceLists = await Promise.all([
    room.task_id ? ids(admin.from('tasks').select('service_id').eq('id', room.task_id).maybeSingle(), ['service_id']) : [],
    room.request_id ? ids(admin.from('task_requests').select('service_id').eq('id', room.request_id).maybeSingle(), ['service_id']) : [],
    room.plan_item_id ? ids(admin.from('social_calendar_items').select('service_id').eq('id', room.plan_item_id).maybeSingle(), ['service_id']) : [],
    room.type === 'plan' && room.plan_id ? ids(admin.from('social_calendar_items').select('service_id').eq('calendar_id', room.plan_id), ['service_id']) : [],
  ])
  const serviceIds = [...new Set(serviceLists.flat())].filter(isUuidish)
  if (!serviceIds.length) return []
  return [...new Set(await ids(admin.from('services').select('category_id').in('id', serviceIds), ['category_id']))]
}

/**
 * Everyone in these departments who still works here: people given the
 * category itself, and people given one of its services — the same reading
 * as loadDepartmentsByEmployee, but only for these departments.
 */
export async function departmentPeopleIds(admin: Admin, departmentIds: string[]): Promise<string[]> {
  const depts = departmentIds.filter(isUuidish)
  if (!depts.length) return []
  const serviceIds = await ids(admin.from('services').select('id').in('category_id', depts), ['id'])
  const [byCategory, byService] = await Promise.all([
    ids(admin.from('employee_service_categories').select('employee_id').in('category_id', depts), ['employee_id']),
    serviceIds.length ? ids(admin.from('employee_services').select('employee_id').in('service_id', serviceIds), ['employee_id']) : [],
  ])
  return [...new Set([...byCategory, ...byService])]
}

/** Of these people, those who still work here. */
async function stillHere(admin: Admin, people: string[]): Promise<string[]> {
  if (!people.length) return []
  return ids(
    admin.from('employees').select('id').in('id', people).eq('is_active', true).or('is_archived.is.null,is_archived.eq.false'),
    ['id'],
  )
}

/**
 * CQIDs who left this room or were taken out of it, read from the room's own
 * notes ("CQ… left the conversation.", "CQ… removed CQ… from …"). The team is
 * not pushed back on them.
 */
export function cqidsWhoLeft(notes: string[]): Set<string> {
  const out = new Set<string>()
  for (const n of notes) {
    const left = /^(\S+) left the conversation\./.exec(n)
    if (left) out.add(left[1].toUpperCase())
    const removed = /^\S+ removed (\S+) from this conversation\./.exec(n)
    if (removed) out.add(removed[1].toUpperCase())
  }
  return out
}

/** The work's own people and everyone in its departments — who a work room is kept open to. */
export async function workTeamIds(admin: Admin, room: TeamRoom): Promise<string[]> {
  const [own, depts] = await Promise.all([
    isWorkRoom(room) ? workPeopleIds(admin, room) : Promise.resolve([] as string[]),
    workDepartmentIds(admin, room),
  ])
  const inDepts = await departmentPeopleIds(admin, depts)
  return stillHere(admin, [...new Set([...own, ...inDepts])])
}
