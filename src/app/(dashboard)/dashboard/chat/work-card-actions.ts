'use server'

/**
 * The work card: the task, request, post or plan a discussion room is about,
 * shown at the top of the room and managed from there.
 *
 * The record is always read from the room itself — the browser only ever
 * names the conversation — and every change goes through the same action and
 * the same permission as the page the record lives on. Being in the room
 * shows the card; it never grants an edit.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { hasPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { requireChatUser, requireChatWriter, requireMembership } from '@/lib/chat/guards'
import { SETTABLE_TASK_STATUSES, setTaskStatus, statusChangeProblem } from '@/lib/mcp/ops-actions'
import { KIND_LABEL, REQUEST_CARD_STATUSES, collectReferences, pickWorkRecord, urlLines, statusLabel, type WorkCard, type WorkCardKind, type WorkReference } from '@/lib/chat/work-card'
import { setRequestStatusAction, assignRequestEmployee } from '../requests/actions'
import { serverBulkAssignEmployees } from '../tasks/actions'
import { createReminder } from './actions-plus'
import type { RequestStatus } from '@/lib/requests/core'

type Result<T> = { ok: true; data: T } | { ok: false; error: string }
type Admin = ReturnType<typeof createAdminClient>

interface Links { task_id?: string | null; request_id?: string | null; plan_item_id?: string | null }

async function roomRecord(admin: Admin, conversationId: string): Promise<{ kind: WorkCardKind; id: string; links: Links } | null> {
  const { data } = await admin.from('conversations')
    .select('type, task_id, request_id, plan_item_id, plan_id')
    .eq('id', conversationId).maybeSingle()
  const rec = pickWorkRecord(data)
  return rec ? { ...rec, links: (data ?? {}) as Links } : null
}

/**
 * Reference pictures and links of the work: what the planned post carries and
 * what the request carries, whichever form the work is in now. A lookup that
 * fails just adds nothing — the card still shows.
 */
async function referencesOf(admin: Admin, links: Links): Promise<WorkReference[]> {
  const found: { url?: unknown; label?: unknown }[] = []
  try {
    const itemBy = (col: string, id: string) => admin.from('social_calendar_items').select('reference_url, reference_urls').eq(col, id).limit(1).maybeSingle()
    const item = links.plan_item_id ? await itemBy('id', links.plan_item_id)
      : links.request_id ? await itemBy('request_id', links.request_id)
      : links.task_id ? await itemBy('task_id', links.task_id) : null
    const it = item?.data as { reference_url?: string | null; reference_urls?: string[] | null } | null | undefined
    if (it) for (const url of it.reference_urls?.length ? it.reference_urls : [it.reference_url]) found.push({ url })
  } catch { /* no plan references */ }
  try {
    const reqBy = (col: string, id: string) => admin.from('task_requests').select('description, reference_link, content_link, extra_links, content_brief').eq(col, id).limit(1).maybeSingle()
    const req = links.request_id ? await reqBy('id', links.request_id)
      : links.task_id ? await reqBy('promoted_task_id', links.task_id) : null
    const r = req?.data as { reference_link?: string | null; content_link?: string | null; description?: string | null; extra_links?: unknown; content_brief?: { links?: unknown; referenceImages?: unknown } | null } | null | undefined
    if (r) {
      const briefImages = r.content_brief?.referenceImages
      if (Array.isArray(briefImages)) for (const url of briefImages) found.push({ url })
      found.push(...urlLines(r.description))
      if (r.reference_link) found.push({ url: r.reference_link, label: 'Reference' })
      if (r.content_link) found.push({ url: r.content_link, label: 'Content' })
      for (const list of [r.content_brief?.links, r.extra_links]) {
        if (Array.isArray(list)) for (const l of list) if (l && typeof l === 'object') found.push(l as { url?: unknown; label?: unknown })
      }
    }
  } catch { /* no request references */ }
  try {
    if (links.task_id) {
      const { data: t } = await admin.from('tasks').select('description').eq('id', links.task_id).maybeSingle()
      found.push(...urlLines((t as { description?: string | null } | null)?.description))
    }
  } catch { /* no task references */ }
  return collectReferences(found)
}

async function cqidsOf(admin: Admin, ids: (string | null | undefined)[]): Promise<{ employeeId: string; cqid: string }[]> {
  const wanted = [...new Set(ids.filter((v): v is string => !!v))]
  if (!wanted.length) return []
  const { data } = await admin.from('employees').select('id, cqid').in('id', wanted)
  return ((data ?? []) as { id: string; cqid: string | null }[]).filter(e => e.cqid).map(e => ({ employeeId: e.id, cqid: e.cqid as string }))
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

/** The card for this room, or null when the room is not about a record. */
export async function getWorkCard(conversationId: string): Promise<Result<WorkCard | null>> {
  const auth = await requireChatUser()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const rec = await roomRecord(admin, conversationId)
  if (!rec) return { ok: true, data: null }

  const references = rec.kind === 'plan' ? [] : await referencesOf(admin, rec.links)

  if (rec.kind === 'task') {
    const [{ data: t }, { data: rows }] = await Promise.all([
      admin.from('tasks').select('id, task_number, title, status, task_date, deleted_at, client:clients(name), service:services(name)').eq('id', rec.id).maybeSingle(),
      admin.from('task_assignments').select('employee_id').eq('task_id', rec.id),
    ])
    if (!t || t.deleted_at) return { ok: true, data: null }
    const status = String(t.status ?? '')
    const canStatus = hasPermission(me, PERMS.TASKS_EDIT) && status !== 'invoiced' && status !== 'paid'
    return { ok: true, data: {
      kind: 'task', id: rec.id, ref: t.task_number ? `#${t.task_number}` : null, title: t.title ?? 'Task',
      status, statusLabel: statusLabel('task', status), date: t.task_date ?? null, dateLabel: 'Date',
      client: one(t.client as { name?: string } | { name?: string }[] | null)?.name ?? null,
      service: one(t.service as { name?: string } | { name?: string }[] | null)?.name ?? null,
      assignees: await cqidsOf(admin, ((rows ?? []) as { employee_id: string }[]).map(r => r.employee_id)),
      href: `/dashboard/tasks?task=${rec.id}`,
      statusOptions: canStatus ? SETTABLE_TASK_STATUSES.filter(s => s !== status).map(s => ({ value: s, label: statusLabel('task', s) })) : [],
      canAssign: hasPermission(me, PERMS.TASKS_ASSIGN), multiAssign: true, references,
    } }
  }

  if (rec.kind === 'request') {
    const { data: r } = await admin.from('task_requests')
      .select('id, ref_no, title, status, due_date, assigned_employee_id, promoted_task_id, client:clients(name), service:services(name)')
      .eq('id', rec.id).maybeSingle()
    if (!r) return { ok: true, data: null }
    const status = String(r.status ?? '')
    const canManage = hasPermission(me, PERMS.REQUESTS_MANAGE)
    return { ok: true, data: {
      kind: 'request', id: rec.id, ref: r.ref_no ? String(r.ref_no) : null, title: r.title ?? 'Request',
      status, statusLabel: statusLabel('request', status), date: r.due_date ?? null, dateLabel: 'Due',
      client: one(r.client as { name?: string } | { name?: string }[] | null)?.name ?? null,
      service: one(r.service as { name?: string } | { name?: string }[] | null)?.name ?? null,
      assignees: await cqidsOf(admin, [r.assigned_employee_id]),
      href: `/dashboard/requests?focus=${rec.id}`,
      // A request that became a task follows the task; its status is not set by hand.
      statusOptions: canManage && !r.promoted_task_id
        ? REQUEST_CARD_STATUSES.filter(s => s !== status).map(s => ({ value: s, label: statusLabel('request', s) })) : [],
      canAssign: canManage, multiAssign: false, references,
    } }
  }

  if (rec.kind === 'plan_item') {
    const { data: p } = await admin.from('social_calendar_items')
      .select('id, title, status, content_type, scheduled_date, assigned_employee_id, calendar_id, calendar:social_calendars(client:clients(name))')
      .eq('id', rec.id).maybeSingle()
    if (!p) return { ok: true, data: null }
    const cal = one(p.calendar as { client?: { name?: string } | { name?: string }[] | null } | { client?: { name?: string } | { name?: string }[] | null }[] | null)
    const status = String(p.status ?? '')
    return { ok: true, data: {
      kind: 'plan_item', id: rec.id, ref: null, title: p.title ?? 'Post',
      status, statusLabel: statusLabel('plan_item', status), date: p.scheduled_date ?? null, dateLabel: 'Posting',
      client: one(cal?.client)?.name ?? null, service: p.content_type ? statusLabel('plan_item', String(p.content_type)) : null,
      assignees: await cqidsOf(admin, [p.assigned_employee_id]),
      href: `/dashboard/social-calendar?calendar=${p.calendar_id}`,
      statusOptions: [], canAssign: false, multiAssign: false, references,
    } }
  }

  const { data: c } = await admin.from('social_calendars')
    .select('id, title, month, status, client:clients(name)').eq('id', rec.id).maybeSingle()
  if (!c) return { ok: true, data: null }
  const status = String(c.status ?? '')
  return { ok: true, data: {
    kind: 'plan', id: rec.id, ref: null, title: c.title || 'Month plan',
    status, statusLabel: statusLabel('plan', status), date: c.month ?? null, dateLabel: 'Month',
    client: one(c.client as { name?: string } | { name?: string }[] | null)?.name ?? null, service: null,
    assignees: [], href: `/dashboard/social-calendar?calendar=${rec.id}`,
    statusOptions: [], canAssign: false, multiAssign: false, references,
  } }
}

/** Leave a line in the room, so everyone sees what changed and their card catches up. */
async function note(admin: Admin, conversationId: string, employeeId: string, body: string) {
  await admin.from('messages').insert({ conversation_id: conversationId, sender_id: employeeId, body, kind: 'system' })
}

/** Change the status of the room's task or request. */
export async function setWorkCardStatus(conversationId: string, status: string): Promise<Result<void>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const rec = await roomRecord(admin, conversationId)
  if (!rec) return { ok: false, error: 'This chat is not linked to a task or request.' }

  if (rec.kind === 'task') {
    if (!hasPermission(me, PERMS.TASKS_EDIT)) return { ok: false, error: 'You do not have permission to change this task.' }
    const { data: t } = await admin.from('tasks').select('task_number, status').eq('id', rec.id).is('deleted_at', null).maybeSingle()
    if (!t?.task_number) return { ok: false, error: 'Task not found.' }
    const problem = statusChangeProblem(String(t.status), status)
    if (problem) return { ok: false, error: problem }
    const res = await setTaskStatus(admin, t.task_number, status, { actorId: me.employeeId, via: 'Chat' })
    if (!res.ok) return { ok: false, error: res.error }
    await note(admin, conversationId, me.employeeId, `${me.cqid} set the task to ${statusLabel('task', status)}.`)
    return { ok: true, data: undefined }
  }

  if (rec.kind === 'request') {
    if (!(REQUEST_CARD_STATUSES as readonly string[]).includes(status)) return { ok: false, error: 'That status cannot be set here.' }
    const { data: r } = await admin.from('task_requests').select('promoted_task_id').eq('id', rec.id).maybeSingle()
    if (!r) return { ok: false, error: 'Request not found.' }
    if (r.promoted_task_id) return { ok: false, error: 'This request is already a task. Change the task instead.' }
    const res = await setRequestStatusAction(rec.id, status as RequestStatus)
    if (!res.ok) return { ok: false, error: res.error ?? 'Could not update the request.' }
    await note(admin, conversationId, me.employeeId, `${me.cqid} set the request to ${statusLabel('request', status)}.`)
    return { ok: true, data: undefined }
  }

  return { ok: false, error: 'Change this from the plan itself.' }
}

/** Set who the room's task or request is assigned to. Only people in the room can be chosen. */
export async function setWorkCardAssignees(
  conversationId: string, employeeIds: string[],
  /** Ring the newly assigned people, the way a chat reminder does (on unless turned off). */
  opts: { alert?: boolean } = {},
): Promise<Result<{ alerted: number }>> {
  const auth = await requireChatWriter()
  if (!auth.ok) return auth
  const me = auth.me
  const membership = await requireMembership(conversationId, me.employeeId)
  if (!membership.ok) return membership
  const admin = createAdminClient()
  const rec = await roomRecord(admin, conversationId)
  if (!rec || (rec.kind !== 'task' && rec.kind !== 'request')) return { ok: false, error: 'Assign this from the plan itself.' }

  const wanted = [...new Set(employeeIds)]
  const { data: rows } = await admin.from('conversation_members').select('employee_id').eq('conversation_id', conversationId)
  const inRoom = new Set(((rows ?? []) as { employee_id: string }[]).map(r => r.employee_id))
  if (wanted.some(id => !inRoom.has(id))) return { ok: false, error: 'Choose from the people in this chat.' }

  // Who had it before, and what it is called: for telling only the newly assigned.
  const [before, title] = rec.kind === 'task'
    ? await Promise.all([
        admin.from('task_assignments').select('employee_id').eq('task_id', rec.id).then(r => ((r.data ?? []) as { employee_id: string }[]).map(x => x.employee_id)),
        admin.from('tasks').select('task_number, title').eq('id', rec.id).maybeSingle().then(r => `Task${r.data?.task_number ? ` #${r.data.task_number}` : ''}: ${r.data?.title ?? ''}`),
      ])
    : await admin.from('task_requests').select('ref_no, title, assigned_employee_id').eq('id', rec.id).maybeSingle()
        .then(r => [r.data?.assigned_employee_id ? [r.data.assigned_employee_id as string] : [], `${KIND_LABEL.request}${r.data?.ref_no ? ` ${r.data.ref_no}` : ''}: ${r.data?.title ?? ''}`] as [string[], string])

  const res = rec.kind === 'task'
    ? await serverBulkAssignEmployees([rec.id], wanted)
    : wanted.length > 1 ? { ok: false, error: 'A request has one assignee.' } : await assignRequestEmployee(rec.id, wanted[0] ?? null)
  if (!res.ok) return { ok: false, error: res.error ?? 'Could not assign.' }

  const who = (await cqidsOf(admin, wanted)).map(p => p.cqid)
  await note(admin, conversationId, me.employeeId,
    who.length ? `${me.cqid} assigned this to ${who.join(', ')}.` : `${me.cqid} cleared the assignee.`)

  // The newly assigned get a ringing alert in this chat, like a reminder set
  // for them: a highlighted card here, their phone rings, and a tap opens it.
  const fresh = wanted.filter(id => !before.includes(id) && id !== me.employeeId)
  let alerted = 0
  if (opts.alert !== false && fresh.length) {
    const rung = await createReminder(conversationId, {
      title: `Assigned to you — ${title.trim()}`.slice(0, 500), remindAt: null, ring: true, recipients: fresh,
    })
    if (rung.ok) alerted = fresh.length
  }
  return { ok: true, data: { alerted } }
}
