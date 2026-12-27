'use server'

/**
 * My Work — server actions for a designer's own queue.
 *
 * Permission model: requests.work_own, plus a per-row assignment check that
 * the permission alone cannot express. The key says "may work an assigned
 * queue"; the check says "…and this row is yours". Both are required on every
 * mutation — holding the key is never sufficient to touch a row you were not
 * assigned.
 *
 * Deliberately NOT reusing setRequestStatusAction: its STATUS_PERM map gates
 * in_progress / delivered / completed behind requests.manage, which also
 * unlocks the whole inbox. This module is the narrow door.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission, requireReadPermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { syncRequestStatusFromTask } from '@/lib/requests/task-sync'
import { setTaskStatus } from '@/lib/mcp/ops-actions'
import { fillTaskBilling } from '@/lib/tasks/fill-billing'
import { autoLinkTaskPackage } from '@/lib/packages/auto-link'
import { isChecklistRequest } from '@/lib/requests/kind'
import { nextTaskNumber } from '@/lib/utils/task-code'
import { todayISO } from '@/lib/utils/local-date'
import { loadMyWork } from '@/lib/requests/my-work-load'
import { isLiveTask } from '@/lib/requests/delete-rules'
import { deleteCalendarItem } from '@/app/(dashboard)/dashboard/social-calendar/actions'
import { taskOwnerForClient } from '@/lib/brands/in-house-load'
import { captionHtmlToText } from '@/lib/social/plan'
import {
  stageOf, stageOfPlan, canMove, STAGE_TARGET_STATUS, STAGE_LABEL,
  moveRefusalReason, type WorkStage,
} from '@/lib/requests/my-work'

const REVALIDATE = '/dashboard/my-work'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
}

export interface MyWorkRow {
  id: string
  /** Which queue this came from. A designer should not have to care, but the
   *  move path differs: a request drives a promoted task, a plan item becomes
   *  one directly (no request, no REQ number). */
  source: 'request' | 'plan'
  ref_no: number | null
  title: string
  description: string | null
  /** Request status for 'request'; the linked task's status (or null) for 'plan'. */
  status: string
  due_date: string | null
  priority: string | null
  created_at: string
  client_name: string | null
  service_name: string | null
  task_number: number | null
  /**
   * Complimentary or setup work: it is ticked off in place and never becomes a
   * task, so it never carries a task number and never reaches an invoice.
   */
  checklist?: boolean
  /** No work record stands behind it, so an admin may delete it. */
  removable?: boolean
}

/**
 * The caller's own assigned queue. Never takes an employee id — it is always
 * the signed-in user, so there is no parameter to tamper with.
 */
export async function fetchMyWork(): Promise<ActionResult<MyWorkRow[]>> {
  const guard = await requireReadPermission(PERMS.REQUESTS_WORK_OWN)
  if (!guard.ok) return { ok: false, error: guard.error }
  try {
    return { ok: true, data: await loadMyWork(createAdminClient(), guard.employeeId) }
  } catch {
    return { ok: false, error: 'Could not load the work. Try again.' }
  }
}

/**
 * Delete a plan card for good (admin only). The calendar's own delete does the
 * work; this adds the rule that a plan with a standing task stays — including
 * one started straight from the plan, which the calendar's delete doesn't check.
 */
export async function deletePlanCard(itemId: string): Promise<ActionResult> {
  // Same two steps as deleteRequests: the write guard (read-only during a
  // "view as" preview), then admins only.
  const guard = await requirePermission(PERMS.SOCIAL_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!guard.isAdmin) return { ok: false, error: 'Only an admin can delete cards.' }
  const { data, error } = await createAdminClient().from('social_calendar_items')
    .select('id, task:tasks!social_calendar_items_task_id_fkey(status, deleted_at)')
    .eq('id', itemId).maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: 'It is no longer there. Reload the page.' }
  const task = (Array.isArray(data.task) ? data.task[0] : data.task) as { status?: string; deleted_at?: string | null } | null
  if (isLiveTask(task)) return { ok: false, error: 'It has a task now. Cancel or delete the task first.' }
  const res = await deleteCalendarItem(itemId)
  if (res.ok) revalidatePath(REVALIDATE)
  return { ok: res.ok, error: res.error }
}

/** " (moved for CQID004)" — appended to a log note when a manager moved the card. */
async function onBehalfNote(employeeId: string): Promise<string> {
  try {
    const { data } = await createAdminClient().from('employees').select('cqid').eq('id', employeeId).maybeSingle()
    return ` (moved for ${(data as { cqid?: string } | null)?.cqid ?? 'a team member'})`
  } catch { return ' (moved for a team member)' }
}

/** A PostgREST row whose shape we know but whose generated types cannot
 *  express a string-built select. One narrow alias beats scattering `any`. */
type Row = Record<string, unknown> & { [k: string]: any }   // eslint-disable-line @typescript-eslint/no-explicit-any

/** Task status that backs each stage. Round-trips through
 *  requestStatusFromTask() to exactly the stage it came from:
 *    in_progress → request in_progress → 'working'
 *    delivered   → request delivered   → 'delivered'
 *    done        → request completed   → 'done'
 *  so driving the task can never leave the board showing a different column
 *  from the one the card was dropped in. */
const STAGE_TASK_STATUS: Partial<Record<WorkStage, string>> = {
  working: 'in_progress',
  delivered: 'delivered',
  done: 'done',
}

/**
 * Find or create the task behind a request, and return its id.
 *
 * The designer never sees or chooses a price: the task is inserted at zero and
 * fillTaskBilling then reads the client/service pricing matrix server-side,
 * the same pricing the Add Task form gets for anyone who cannot see it. It asks
 * for no task permission: the caller's own guard has already let the move
 * through. A wrong number is worse than a late one, so the amount is never
 * guessed here.
 */
/**
 * Record the person moving their card as assigned to its task. Tasks made
 * from My Work used to carry no assignee at all, so the designer was missing
 * from every assignee view — their own "Mine" list on Contributions, the
 * dashboard's open-tasks widget — and nothing on the task said who made it.
 * Idempotent and best-effort: a failure here never undoes the move.
 */
async function ensureAssigned(admin: ReturnType<typeof createAdminClient>, taskId: string, employeeId: string): Promise<void> {
  try {
    const { data: existing } = await admin.from('task_assignments')
      .select('id').eq('task_id', taskId).eq('employee_id', employeeId).limit(1)
    if (!existing?.length) await admin.from('task_assignments').insert({ task_id: taskId, employee_id: employeeId })
  } catch { /* the move already succeeded */ }
}

/**
 * Change a task's status the way the Tasks page and the Requests board do
 * (setTaskStatus): draft invoices, derived billing, analytics and the linked
 * request all follow. A task already at that status (one just created) only
 * has its request mirrored. Returns an error message, or null.
 */
async function moveTaskStatus(
  admin: ReturnType<typeof createAdminClient>, taskId: string, to: string, actorId: string,
): Promise<string | null> {
  const { data: t } = await admin.from('tasks').select('task_number, status').eq('id', taskId).maybeSingle()
  if (!t) return 'Could not update the task status. Try again.'
  if (t.status === to) {
    await syncRequestStatusFromTask(taskId, to)
    return null
  }
  const res = await setTaskStatus(admin, t.task_number, to, { actorId, via: 'My Work' })
  return res.ok ? null : res.error
}

async function ensureTaskForRequest(
  admin: ReturnType<typeof createAdminClient>,
  req: Row,
  employeeId: string,
): Promise<{ taskId: string; created: boolean; warning?: string }> {
  if (req.promoted_task_id) return { taskId: req.promoted_task_id, created: false }

  const maxRow = await admin.from('tasks')
    .select('task_number').order('task_number', { ascending: false, nullsFirst: false })
    .limit(1).maybeSingle()

  // A request from a brand's in-house client becomes the brand's internal
  // work, so it is never invoiced (lib/brands/in-house).
  const owner = await taskOwnerForClient(admin, req.client_id ?? null)
  const payload: Record<string, unknown> = {
    task_number: nextTaskNumber(maxRow.data?.task_number),
    title: req.title,
    description: req.description ?? null,
    ...owner,
    service_id: req.service_id ?? null,
    task_date: req.due_date || todayISO(),
    status: 'in_progress',
    quantity: 1,
    billing_amount: 0,
    billing_amount_inr: 0,
    created_by: employeeId,
  }
  const { data: task, error } = await admin.from('tasks').insert(payload).select('id').single()
  if (error || !task) throw new Error(error?.message || 'Could not create the task.')

  // Link it the same way the inbox does, so the request is "promoted" by every
  // reader (including task-sync, which only looks at promoted_task_id).
  // Conditional, so two concurrent moves (or the inbox at the same moment)
  // cannot both attach a task: the loser removes the task it just made and
  // uses the one that won, instead of leaving a second billable task behind.
  const { data: linked, error: linkErr } = await admin.from('task_requests')
    .update({ promoted_task_id: task.id, updated_at: new Date().toISOString() })
    .eq('id', req.id).is('promoted_task_id', null)
    .select('id')
  if (linkErr || !linked?.length) {
    await admin.from('tasks').delete().eq('id', task.id)
    const { data: now } = await admin.from('task_requests').select('promoted_task_id').eq('id', req.id).maybeSingle()
    if (now?.promoted_task_id) return { taskId: now.promoted_task_id, created: false }
    throw new Error(linkErr?.message || 'Could not link the task to this request. Try again.')
  }

  // Price it. Fire-and-forget would be wrong here — a task stuck at zero is a
  // silently unbilled job — but a pricing failure must not undo real work
  // either, so it is reported as a warning instead of an error.
  let warning: string | undefined
  try {
    await fillTaskBilling(task.id, req.client_id ?? null, req.service_id ?? null, 1)
  } catch {
    warning = 'The task was created but could not be priced automatically — a manager should set its amount.'
  }

  // …and put it inside the client's package if one covers this service, so work
  // their retainer already pays for never reaches the invoice as its own line.
  // After pricing, never instead of it: the link changes invoicing only.
  await autoLinkTaskPackage(admin, task.id)

  void logActivity({
    actorId: employeeId, entityType: 'task', entityId: task.id,
    action: 'created', category: 'crm', clientId: req.client_id ?? null,
    detail: { label: 'Auto-created from My Work', requestId: req.id, refNo: req.ref_no },
  })

  return { taskId: task.id, created: true, warning }
}

/**
 * Move one of the caller's own requests to a new stage.
 *
 * Gates, in order — each load-bearing:
 *   1. holds requests.work_own
 *   2. the row is assigned to THEM (the permission cannot express this)
 *   3. the stage transition is legal (forward, or Delivered → Working)
 *
 * THE TASK IS THE SOURCE OF TRUTH, NOT THE REQUEST. Once a request carries a
 * promoted_task_id, syncRequestStatusFromTask mirrors the task's status onto
 * it (and emails the requester on delivered/completed). Writing the request
 * status directly as well would mean two writers for one fact, and the sync
 * would overwrite whatever this action set the moment the task next changed.
 * So every forward move ensures a task exists and then moves the TASK; the
 * request — and the client's portal — follow from the sync.
 *
 * That also delivers the auto-task behaviour: starting work IS what creates the
 * task, rather than a manager having to promote it from the inbox first.
 */
export async function moveMyWork(
  requestId: string, toStage: WorkStage, source: 'request' | 'plan' = 'request',
): Promise<ActionResult<{ status: string; taskCreated?: boolean; warning?: string }>> {
  const guard = await requirePermission(PERMS.REQUESTS_WORK_OWN)
  if (!guard.ok) return { ok: false, error: guard.error }
  return moveWorkFor(requestId, toStage, source, { assigneeId: guard.employeeId, actorId: guard.employeeId })
}

// ── Team view: a manager moving someone else's card ─────────────────────────
//
// Designers do not always move their own cards along. Whoever runs the work —
// admin, content planner, task manager (requests.manage) — can open a team
// member's board and move cards FOR them. It is the same move as the
// designer's own: same legal transitions, same task creation and pricing, the
// task assigned to the DESIGNER (it is their work). Only the log differs: the
// actor is the manager, and the note says whose card it was.

/** Active people who have work assigned, with how much is open and overdue. */
export interface TeamMemberLoad { employeeId: string; cqid: string; open: number; overdue: number }

/** One team member's board, for a manager. */
export async function fetchTeamWork(employeeId: string): Promise<ActionResult<MyWorkRow[]>> {
  const guard = await requireReadPermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  try {
    return { ok: true, data: await loadMyWork(createAdminClient(), employeeId) }
  } catch {
    return { ok: false, error: 'Could not load the work. Try again.' }
  }
}

/** Move a team member's card on their behalf. */
export async function moveTeamWork(
  employeeId: string, requestId: string, toStage: WorkStage, source: 'request' | 'plan' = 'request',
): Promise<ActionResult<{ status: string; taskCreated?: boolean; warning?: string }>> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!employeeId) return { ok: false, error: 'Pick whose board to update.' }
  return moveWorkFor(requestId, toStage, source, { assigneeId: employeeId, actorId: guard.employeeId })
}

interface MoveParties {
  /** Whose card it is — must be the row's assignee; the task is assigned to them. */
  assigneeId: string
  /** Who pressed the button — recorded in the activity log. */
  actorId: string
}

async function moveWorkFor(
  requestId: string, toStage: WorkStage, source: 'request' | 'plan', who: MoveParties,
): Promise<ActionResult<{ status: string; taskCreated?: boolean; warning?: string }>> {
  if (source === 'plan') return movePlanItem(requestId, toStage, who)
  const forOther = who.actorId !== who.assigneeId
  const forNote = forOther ? await onBehalfNote(who.assigneeId) : ''

  const admin = createAdminClient()
  const { data: req, error } = await admin
    .from('task_requests')
    .select('id, ref_no, title, description, status, assigned_employee_id, promoted_task_id, client_id, service_id, due_date, kind')
    .eq('id', requestId).maybeSingle()
  if (error || !req) return { ok: false, error: 'That work item could not be found.' }

  // The check the permission cannot make. Admins are NOT exempt here: an admin
  // moving someone else's card should do it from the inbox, where the action is
  // logged as an inbox change rather than as the assignee's own progress.
  if ((req as Row).assigned_employee_id !== who.assigneeId) {
    return { ok: false, error: 'This work is assigned to someone else.' }
  }

  const from = stageOf((req as Row).status)
  if (from === toStage) return { ok: true, data: { status: (req as Row).status } }
  if (!canMove(from, toStage)) {
    return { ok: false, error: moveRefusalReason(from, toStage) }
  }

  const taskStatus = STAGE_TASK_STATUS[toStage]
  if (!taskStatus) return { ok: false, error: moveRefusalReason(from, toStage) }

  // ── Checklist item: ticked off, not delivered ─────────────────────────────
  // Complimentary work and brand setup have no price, so promoting one to a
  // task would put ₹0 work into the billing pipeline and — through the status
  // sync below — tell the client their request had started. It simply carries
  // its own status instead.
  if (isChecklistRequest(req as { kind?: string | null })) {
    const target = STAGE_TARGET_STATUS[toStage]!
    const { error: updErr } = await admin
      .from('task_requests')
      .update({ status: target, updated_at: new Date().toISOString() })
      .eq('id', requestId)
    if (updErr) return { ok: false, error: 'Could not update this item. Try again.' }

    void logActivity({
      actorId: who.actorId, entityType: 'client', entityId: (req as Row).client_id ?? '',
      action: 'updated', category: 'crm', clientId: (req as Row).client_id ?? null,
      note: `Complimentary: ${(req as Row).title} → ${STAGE_LABEL[toStage]}${forNote}`,
      detail: { requestId, from, to: toStage, kind: 'checklist', ...(forOther ? { onBehalfOf: who.assigneeId } : {}) },
    })

    revalidatePath(REVALIDATE); revalidatePath('/dashboard/requests')
    return { ok: true, data: { status: target } }
  }

  let taskId: string
  let created = false
  let warning: string | undefined
  try {
    const r = await ensureTaskForRequest(admin, req, who.assigneeId)
    taskId = r.taskId; created = r.created; warning = r.warning
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not create the task for this work.' }
  }

  // Through the Tasks page's status path, which also mirrors onto the request
  // (client_status, portal timeline, milestone email) — so there is
  // deliberately no separate notifyRequesterStatus call here.
  const taskErr = await moveTaskStatus(admin, taskId, taskStatus, who.actorId)
  if (taskErr) return { ok: false, error: taskErr }
  await ensureAssigned(admin, taskId, who.assigneeId)

  const target = STAGE_TARGET_STATUS[toStage]!

  void logActivity({
    actorId: who.actorId, entityType: 'task', entityId: taskId,
    action: 'updated', category: 'crm', clientId: (req as Row).client_id ?? null,
    note: `My Work: ${(req as Row).ref_no ? `REQ-${String((req as Row).ref_no).padStart(4, '0')}` : 'request'} → ${STAGE_LABEL[toStage]}${forNote}`,
    detail: { requestId, from, to: toStage, taskStatus, taskCreated: created, ...(forOther ? { onBehalfOf: who.assigneeId } : {}) },
  })

  revalidatePath(REVALIDATE); revalidatePath('/dashboard/requests'); revalidatePath('/dashboard/tasks')
  return { ok: true, data: { status: target, taskCreated: created, warning } }
}

/**
 * Move a CALENDAR PLAN ITEM. Same board, different plumbing.
 *
 * A plan item has no request behind it, so there is nothing to promote and no
 * REQ number to mint — it goes straight to a task, which is the second exit
 * added in e7d9b7b. That is deliberate and is the whole "stop doing the same
 * work twice" point: the planner already described the job on the calendar, so
 * starting it should not require re-typing it into Requests first.
 *
 * The task carries the item's own service and date, and is priced from the
 * matrix exactly like the request path.
 */
async function movePlanItem(
  itemId: string, toStage: WorkStage, who: MoveParties,
): Promise<ActionResult<{ status: string; taskCreated?: boolean; warning?: string }>> {
  const admin = createAdminClient()
  const employeeId = who.assigneeId
  const forOther = who.actorId !== who.assigneeId
  const forNote = forOther ? await onBehalfNote(who.assigneeId) : ''

  const { data: item, error } = await admin
    .from('social_calendar_items')
    .select('id, title, caption, notes, scheduled_date, status, service_id, assigned_employee_id, request_id, task_id, ' +
      'task:tasks!social_calendar_items_task_id_fkey(id, status, deleted_at), ' +
      'calendar:social_calendars(client_id)')
    .eq('id', itemId).maybeSingle()
  if (error || !item) return { ok: false, error: 'That plan item could not be found.' }

  const it = item as unknown as Row
  if (it.assigned_employee_id !== employeeId) {
    return { ok: false, error: 'This work is assigned to someone else.' }
  }
  if (it.request_id) {
    return { ok: false, error: 'This item went to Requests — move it from the request card instead.' }
  }

  const live = it.task && !it.task.deleted_at ? it.task : null
  const from = stageOfPlan(live?.status)
  if (from === toStage) return { ok: true, data: { status: live?.status ?? '' } }
  if (!canMove(from, toStage)) return { ok: false, error: moveRefusalReason(from, toStage) }

  const taskStatus = STAGE_TASK_STATUS[toStage]
  if (!taskStatus) return { ok: false, error: moveRefusalReason(from, toStage) }

  let taskId: string = live?.id
  let created = false
  let warning: string | undefined

  if (!taskId) {
    const cal = Array.isArray(it.calendar) ? it.calendar[0] : it.calendar
    const clientId = cal?.client_id ?? null
    // A brand's own social plan: the task is the brand's internal work.
    const owner = await taskOwnerForClient(admin, clientId)
    const maxRow = await admin.from('tasks')
      .select('task_number').order('task_number', { ascending: false, nullsFirst: false })
      .limit(1).maybeSingle()
    const { data: task, error: tErr } = await admin.from('tasks').insert({
      task_number: nextTaskNumber(maxRow.data?.task_number),
      title: it.title,
      // The caption is the planner's rich text (a small HTML fragment); a task
      // description is plain text, so tags must not be copied into it.
      description: captionHtmlToText(it.caption).trim() || it.notes || null,
      ...owner,
      service_id: it.service_id ?? null,
      task_date: it.scheduled_date || todayISO(),
      status: taskStatus,
      quantity: 1, billing_amount: 0, billing_amount_inr: 0,
      created_by: employeeId,
    }).select('id').single()
    if (tErr || !task) return { ok: false, error: tErr?.message || 'Could not create the task.' }
    taskId = task.id
    created = true

    // Claim the item for the task, on the link exactly as it was read: no task
    // yet, or the task that has since gone to the Trash. Conditional, so two
    // concurrent moves cannot both attach — the loser cleans up the task it
    // just made rather than leaving a duplicate behind.
    //
    // This used to claim only "no task yet". An item whose task was trashed
    // still points at that task, so the claim never matched: the card could
    // not be started again, and the refusal blamed a colleague.
    const claim = admin.from('social_calendar_items')
      .update({ task_id: taskId, status: 'tasked', updated_at: new Date().toISOString() })
      .eq('id', itemId)
    const { data: claimed, error: claimErr } = await (
      it.task_id ? claim.eq('task_id', it.task_id) : claim.is('task_id', null)
    ).select('id')
    if (!claimed?.length) {
      await admin.from('tasks').delete().eq('id', taskId)
      return {
        ok: false,
        error: claimErr
          ? `Could not start this item (${claimErr.message}). Try again.`
          : 'Someone else started this item — reload the board.',
      }
    }

    try {
      await fillTaskBilling(taskId, clientId, it.service_id ?? null, 1)
    } catch {
      warning = 'The task was created but could not be priced automatically — a manager should set its amount.'
    }
    await autoLinkTaskPackage(admin, taskId)
  } else {
    const uErr = await moveTaskStatus(admin, taskId, taskStatus, who.actorId)
    if (uErr) return { ok: false, error: uErr }
  }
  await ensureAssigned(admin, taskId, employeeId)

  void logActivity({
    actorId: who.actorId, entityType: 'task', entityId: taskId,
    action: created ? 'created' : 'updated', category: 'crm',
    note: `My Work: plan item → ${STAGE_LABEL[toStage]}${forNote}`,
    // A plan item turned into a task on Start is work begun, not a task
    // entered — labelled so the "tasks entered" ownership count skips it.
    detail: { itemId, from, to: toStage, taskStatus, taskCreated: created, ...(created ? { label: 'Auto-created from My Work' } : {}), ...(forOther ? { onBehalfOf: who.assigneeId } : {}) },
  })

  revalidatePath(REVALIDATE)
  revalidatePath('/dashboard/social-calendar'); revalidatePath('/dashboard/tasks')
  return { ok: true, data: { status: taskStatus, taskCreated: created, warning } }
}

/**
 * The WhatsApp number of the person whose pending work is being shared, so the
 * Share button can open a chat with them directly. Only the digits.
 *
 * Your own number needs requests.work_own (the page's own gate); anyone else's
 * needs requests.manage — the same people who can open that person's board.
 * Null when there is no usable number, and the button then just opens
 * WhatsApp's chat picker.
 */
export async function employeeWhatsAppNumber(employeeId: string): Promise<ActionResult<string | null>> {
  const own = await requireReadPermission(PERMS.REQUESTS_WORK_OWN)
  const isSelf = own.ok && own.employeeId === employeeId
  if (!isSelf) {
    const guard = await requireReadPermission(PERMS.REQUESTS_MANAGE)
    if (!guard.ok) return { ok: false, error: guard.error }
  }
  const { data, error } = await createAdminClient()
    .from('employees').select('phone').eq('id', employeeId).maybeSingle()
  if (error) return { ok: false, error: error.message }
  const digits = String((data as { phone?: string | null } | null)?.phone ?? '').replace(/\D/g, '')
  return { ok: true, data: digits.length >= 10 ? digits : null }
}
