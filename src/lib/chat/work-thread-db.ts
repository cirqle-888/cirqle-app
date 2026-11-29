/**
 * Database side of "one discussion per piece of work" (see ./work-thread).
 *
 * Server-only: every function takes the admin client. Reads that fail (for
 * instance a link column whose migration has not run yet) degrade to "no
 * links known", so a chat button never breaks because of them.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  WORK_THREAD_TYPES, cleanLinks, isUuid, linkFilter, otherLinksFilter,
  type LinkCol, type ThreadRow, type WorkLinks,
} from './work-thread'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, any, any>

export type WorkType = 'plan_item' | 'request' | 'task'
export const isWorkType = (t: string): t is WorkType => (WORK_THREAD_TYPES as readonly string[]).includes(t)

/** A table or column that is not there yet: the migration adding it has not run. */
const notThere = (e: { code?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || e.code === 'PGRST204')

async function one<T>(q: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> {
  try { return (await q).data } catch { return null }
}

/**
 * Every record this piece of work is known by, starting from the one clicked:
 * post → request (social_calendar_items.request_id) → task
 * (task_requests.promoted_task_id), or post → task directly.
 */
export async function resolveWorkLinks(admin: Admin, entityType: WorkType, entityId: string): Promise<WorkLinks> {
  if (!isUuid(entityId)) return {}
  const id = entityId.toLowerCase()
  const links: WorkLinks = {}
  if (entityType === 'task') {
    links.task_id = id
    const req = await one<{ id: string }>(admin.from('task_requests').select('id').eq('promoted_task_id', id).limit(1).maybeSingle())
    if (isUuid(req?.id)) links.request_id = req!.id
    const viaRequest = links.request_id ? `,request_id.eq.${links.request_id}` : ''
    const item = await one<{ id: string }>(admin.from('social_calendar_items').select('id').or(`task_id.eq.${id}${viaRequest}`).limit(1).maybeSingle())
    if (isUuid(item?.id)) links.plan_item_id = item!.id
  } else if (entityType === 'request') {
    links.request_id = id
    const req = await one<{ promoted_task_id: string | null }>(admin.from('task_requests').select('promoted_task_id').eq('id', id).maybeSingle())
    if (isUuid(req?.promoted_task_id)) links.task_id = req!.promoted_task_id!
    const item = await one<{ id: string }>(admin.from('social_calendar_items').select('id').eq('request_id', id).limit(1).maybeSingle())
    if (isUuid(item?.id)) links.plan_item_id = item!.id
  } else {
    links.plan_item_id = id
    const item = await one<{ request_id: string | null; task_id: string | null }>(
      admin.from('social_calendar_items').select('request_id, task_id').eq('id', id).maybeSingle())
    if (isUuid(item?.request_id)) links.request_id = item!.request_id!
    if (isUuid(item?.task_id)) links.task_id = item!.task_id!
    if (links.request_id && !links.task_id) {
      const req = await one<{ promoted_task_id: string | null }>(admin.from('task_requests').select('promoted_task_id').eq('id', links.request_id).maybeSingle())
      if (isUuid(req?.promoted_task_id)) links.task_id = req!.promoted_task_id!
    }
  }
  return cleanLinks(links)
}

/**
 * The record threads matching any link of the work, live and archived.
 * `null` when the lookup itself failed (a link column not migrated yet), so
 * the caller can fall back to the old one-record lookup.
 */
export async function findWorkThreads(admin: Admin, links: WorkLinks): Promise<ThreadRow[] | null> {
  const filter = linkFilter(cleanLinks(links))
  if (!filter) return []
  const { data, error } = await admin
    .from('conversations')
    .select('id, type, archived_at, created_at, plan_item_id, request_id, task_id')
    .in('type', [...WORK_THREAD_TYPES])
    .or(filter)
  if (error) return null
  return (data ?? []) as ThreadRow[]
}

/** Every table that points at a conversation and must follow a merge. Missing tables are skipped. */
const FOLLOWERS = [
  'messages', 'message_reads', 'message_plays', 'message_stars', 'chat_scheduled_messages',
  'approvals', 'workspace_items', 'activity_logs',
] as const

/**
 * Folds duplicate threads of one piece of work into the kept one: members
 * join it (their membership in it, if any, untouched), every message and
 * everything hanging off a message moves, then the empty duplicates go.
 * Stops without deleting on the first failure, so nothing is ever lost;
 * the next click simply tries again.
 */
export async function mergeThreads(admin: Admin, keepId: string, extraIds: string[]): Promise<boolean> {
  const extras = extraIds.filter(isUuid).filter(id => id !== keepId)
  if (!extras.length) return true
  const { data: members, error: readErr } = await admin
    .from('conversation_members').select('employee_id, role, notify_level, last_read_at').in('conversation_id', extras)
  if (readErr) return false
  const seen = new Set<string>()
  const joining = (members ?? []).filter(m => !seen.has(m.employee_id) && seen.add(m.employee_id)).map(m => ({
    conversation_id: keepId, employee_id: m.employee_id,
    // The kept thread has its own owner; people from a folded thread join as what they were, at most a moderator.
    role: m.role === 'owner' ? 'member' : m.role,
    notify_level: m.notify_level, last_read_at: m.last_read_at,
  }))
  if (joining.length) {
    const { error } = await admin.from('conversation_members')
      .upsert(joining, { onConflict: 'conversation_id,employee_id', ignoreDuplicates: true })
    if (error) return false
  }
  for (const table of FOLLOWERS) {
    const { error } = await admin.from(table).update({ conversation_id: keepId }).in('conversation_id', extras)
    if (error && !notThere(error)) return false
  }
  const { error } = await admin.from('conversations').delete().in('id', extras)
  return !error
}

/**
 * Before a record is deleted: a thread it shares with the work's other records
 * drops this one link and lives on under them (the link columns cascade on
 * delete). A thread that was this record's alone still goes with it.
 * False when the thread could not be kept, so the caller can stop the delete.
 */
export async function detachSharedThreads(admin: Admin, col: LinkCol, ids: string[]): Promise<boolean> {
  const clean = ids.filter(isUuid)
  if (!clean.length) return true
  const { error } = await admin.from('conversations').update({ [col]: null }).in(col, clean).or(otherLinksFilter(col))
  return !error || notThere(error)
}
