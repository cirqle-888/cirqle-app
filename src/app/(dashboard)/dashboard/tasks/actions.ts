'use server'

/**
 * Task server actions — wraps the key task lifecycle mutations so they
 * are logged to activity_logs as a side-effect.
 *
 * Strategy:
 *  • Simple state changes (delete, restore, status) live entirely here —
 *    the browser client calls the server action instead of Supabase directly.
 *  • Task create is kept browser-side (complex billing math) but calls
 *    logTaskEvent() afterwards for the log row.
 *
 * All functions follow the same shape as other actions in this codebase:
 *   requirePermission → guard → DB mutation → logActivity (void) → return
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission, requireAnyPermission, requireReadPermission, requireAnyReadPermission } from '@/lib/permissions/check'
import { logActivity } from '@/lib/activity/log'
import { PERMS } from '@/lib/permissions/keys'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { recalcTaskCommissions, syncDraftInvoices } from '@/lib/sync/integrity'
import { rescaleAmountForQuantity } from '@/lib/tasks/pricing'
import { fillTaskBilling, toInr } from '@/lib/tasks/fill-billing'
import { parseBillingRule, isDerivedTask } from '@/lib/tasks/derived-billing'
import {
  recomputeDerivedTask, resyncDerivedForSource, resyncDerivedForMovedTask,
} from '@/lib/tasks/derived-billing-sync'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { recalculatePayrollForMonth } from '@/app/(dashboard)/dashboard/payroll/actions'
import { syncRequestStatusFromTask, syncRequestStatusFromTasks } from '@/lib/requests/task-sync'
import { composeRequestDescription, sanitizeCaptionCanvas, contentTypeWithVariants } from '@/lib/social/plan'
import { retryWithoutScope, withoutScope } from '@/lib/finance/classify'
import { cashbookLockError } from '@/lib/cashbook/lock'
import { activePackagesForClient, type PackageOption } from '@/lib/packages/queries'
import { autoLinkTaskPackage } from '@/lib/packages/auto-link'
import { normalizeNoChargeReason, retryWithoutNoChargeReason, withoutNoChargeReason } from '@/lib/tasks/billable'
import { retryWithoutColumn, withoutColumn } from '@/lib/db/missing-column'
import { invalidateAnalyticsForDates } from '@/lib/analytics/invalidate'
import type { BulkOutcome as BulkRowOutcome } from '@/lib/bulk/outcome'
import { detachSharedThreads } from '@/lib/chat/work-thread-db'
import { INVOICE_LOCKED_STATUSES, isInvoiceLocked, manualStatusProblem } from '@/lib/tasks/status'

const REVALIDATE = '/dashboard/tasks'

/**
 * Fields a derived-billing resync needs, read BEFORE a mutation so a task that
 * moves client/service/month can also refresh the scope it left.
 */
const SCOPE_FIELDS = 'client_id, service_id, task_date, billing_mode'

interface TaskScope {
  clientId?: string | null
  serviceId?: string | null
  taskDate?: string | null
  billingMode?: string | null
}

async function readTaskScope(
  admin: ReturnType<typeof createAdminClient>,
  taskId: string,
): Promise<TaskScope | null> {
  const { data } = await admin.from('tasks').select(SCOPE_FIELDS).eq('id', taskId).maybeSingle()
  if (!data) return null
  const r = data as { client_id?: string | null; service_id?: string | null; task_date?: string | null; billing_mode?: string | null }
  return { clientId: r.client_id, serviceId: r.service_id, taskDate: r.task_date, billingMode: r.billing_mode }
}

/**
 * History moved — drop the cached analytics aggregate for the months touched.
 *
 * Takes DATES rather than ids because a task that moves from March to April
 * makes BOTH months wrong, and only the caller still knows the old one (see
 * `scopeBefore` in serverSaveTask). A current-month date is a no-op — that
 * month is never cached — and so is a locked one, whose figures are frozen.
 *
 * Never throws. A cache that fails to clear shows a stale number for up to a
 * day; a cache that throws fails a save the user already completed.
 */
async function bustAnalytics(...dates: (string | null | undefined)[]): Promise<void> {
  try { await invalidateAnalyticsForDates(dates) } catch { /* the 24h TTL still applies */ }
}

/** The same, for tasks whose dates the caller does not already hold. */
async function bustAnalyticsForTasks(
  admin: ReturnType<typeof createAdminClient>,
  taskIds: readonly string[],
): Promise<void> {
  if (!taskIds.length) return
  const { data } = await admin.from('tasks').select('task_date').in('id', taskIds.slice(0, 500))
  await bustAnalytics(...((data || []) as { task_date: string | null }[]).map(r => r.task_date))
}

/**
 * A task's billing/scope changed — refresh any derived task ("Social Media
 * Handling = 30% of posters") that bills off it. Best-effort: a derived-billing
 * failure must never fail the mutation the user actually asked for.
 */
async function syncDerived(
  admin: ReturnType<typeof createAdminClient>,
  scope: TaskScope | null,
  trigger: string,
  actorId?: string | null,
): Promise<void> {
  if (!scope) return
  try {
    await resyncDerivedForSource(admin as never, scope, trigger, actorId)
  } catch { /* derived billing is additive — never break the primary write */ }
}

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
  /** The action went through, but a side step did not. Shown to the person. */
  warning?: string
}

// ── Soft delete (move to Trash) ───────────────────────────────────────────────

export async function serverDeleteTask(
  taskId: string,
  taskTitle: string,
): Promise<ActionResult<{ deleted_at: string }>> {
  const guard = await requirePermission(PERMS.TASKS_DELETE)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin   = createAdminClient()
  const deletedAt = new Date().toISOString()

  // Read the scope before deleting — afterwards the row is out of the basis
  // and we'd have nothing to tell the derived tasks to refresh from.
  const scope = await readTaskScope(admin, taskId)

  const { error } = await admin
    .from('tasks')
    .update({ deleted_at: deletedAt })
    .eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'deleted',
    detail:     { title: taskTitle },
  })

  // SYNC INTEGRITY!
  await syncDraftInvoices(taskId)
  await syncDerived(admin, scope, `task ${taskTitle} deleted`, guard.employeeId)
  await bustAnalytics(scope?.taskDate)

  return { ok: true, data: { deleted_at: deletedAt } }
}

// ── Restore from Trash ────────────────────────────────────────────────────────

export async function serverRestoreTask(
  taskId: string,
  taskTitle: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_TRASH)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { error } = await admin
    .from('tasks')
    .update({ deleted_at: null })
    .eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'restored',
    detail:     { title: taskTitle },
  })

  // SYNC INTEGRITY!
  await syncDraftInvoices(taskId)
  const restored = await readTaskScope(admin, taskId)
  await syncDerived(admin, restored, `task ${taskTitle} restored`, guard.employeeId)
  await bustAnalytics(restored?.taskDate)

  return { ok: true }
}

// ── Permanent delete ──────────────────────────────────────────────────────────

export async function serverPermanentDeleteTask(
  taskId: string,
  taskTitle: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_TRASH)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  // Log BEFORE deleting and await it: written after, the row's auto-derived
  // task_id references a task that no longer exists and the insert dies on
  // activity_logs_task_id_fkey — the audit entry was silently lost. Written
  // first, the FK is valid, and the delete's ON DELETE SET NULL clears
  // task_id while entity_id + detail keep the historical record.
  await logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'deleted',
    detail:     { title: taskTitle, permanent: true },
  })

  // Read the date before the row is gone — afterwards there is nothing to
  // identify the month whose aggregate this delete just invalidated.
  const scope = await readTaskScope(admin, taskId)

  // A discussion shared with the request or post this task came from stays
  // with them; the task's own link cascades on delete.
  if (!(await detachSharedThreads(admin, 'task_id', [taskId]))) return { ok: false, error: 'Could not keep its discussion — try again.' }

  const { error } = await admin.from('tasks').delete().eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  await bustAnalytics(scope?.taskDate)
  return { ok: true }
}

export async function serverEmptyTrash(taskIds: string[]): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_TRASH)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  if (taskIds.length === 0) return { ok: true }

  await logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   null,
    action:     'deleted',
    detail:     { bulk: true, permanent: true, count: taskIds.length },
  })

  // Dates first, for the same reason as the single permanent delete.
  const { data: doomed } = await admin
    .from('tasks').select('task_date').in('id', taskIds.slice(0, 500))

  if (!(await detachSharedThreads(admin, 'task_id', taskIds))) return { ok: false, error: 'Could not keep the shared discussions — try again.' }

  const CHUNK = 100
  for (let i = 0; i < taskIds.length; i += CHUNK) {
    const chunk = taskIds.slice(i, i + CHUNK)
    const { error } = await admin.from('tasks').delete().in('id', chunk)
    if (error) return { ok: false, error: error.message }
  }

  await bustAnalytics(...((doomed || []) as { task_date: string | null }[]).map(r => r.task_date))
  return { ok: true }
}

// ── Status change ─────────────────────────────────────────────────────────────

export async function serverUpdateTaskStatus(
  taskId: string,
  taskTitle: string,
  fromStatus: string,
  toStatus:   string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  // The status in the database, not the one the browser last saw.
  const { data: current, error: readErr } = await admin
    .from('tasks').select('status').eq('id', taskId).maybeSingle()
  if (readErr) return { ok: false, error: readErr.message }
  if (!current) return { ok: false, error: 'Task not found.' }
  const problem = manualStatusProblem(current.status, toStatus)
  if (problem) return { ok: false, error: problem }

  // Re-opening a cancelled task clears what the cancellation recorded, so a
  // later cancel starts clean. (A Cash Book job-loss entry is not undone here.)
  const reopened = current.status === 'cancelled' && toStatus !== 'cancelled'
  const { data: moved, error } = await admin
    .from('tasks')
    .update(reopened
      ? { status: toStatus, cancelled_by: null, cancellation_notes: null, loss_amount: null, completion_pct: null }
      : { status: toStatus })
    .eq('id', taskId)
    .eq('status', current.status)
    .select('id')
  if (error) return { ok: false, error: error.message }
  // The status guard matches no row when someone else moved the task between
  // the read and this write. Without this check the loser was told it saved.
  if (!moved?.length) return { ok: false, error: 'Someone else just changed this task. Reload and try again.' }

  // Cancelling (or un-cancelling) moves a task in or out of every derived
  // task's basis for that month.
  const scope = await readTaskScope(admin, taskId)

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'status_changed',
    detail:     { title: taskTitle, from: fromStatus, to: toStatus },
  })

  // SYNC INTEGRITY!
  await syncDraftInvoices(taskId)
  await syncDerived(admin, scope, `task ${taskTitle} → ${toStatus}`, guard.employeeId)
  // 'cancelled' is excluded from the aggregate, so a status change can add or
  // remove a task's whole value from a closed month.
  await bustAnalytics(scope?.taskDate)

  // Mirror onto any promoted requests (no-op when none are linked). Awaited:
  // started and left, it could be cut off when the response was sent.
  await syncRequestStatusFromTask(taskId, toStatus)

  return { ok: true }
}

// ── Bulk status change ────────────────────────────────────────────────────────

export async function serverBulkUpdateStatus(
  ids:      string[],
  toStatus: string,
): Promise<ActionResult<BulkRowOutcome>> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  if (!ids.length) return { ok: false, error: 'No tasks selected.' }

  if (isInvoiceLocked(toStatus)) return { ok: false, error: manualStatusProblem(null, toStatus)! }

  const admin = createAdminClient()
  const CHUNK = 100
  // Chunk outcomes are reported rather than bailed on.
  //
  // This used to `return` on the first chunk error, which with 100-row chunks
  // meant a failure on the second chunk left the first hundred ALREADY
  // UPDATED while the UI said "Bulk update failed" — a silent partial apply
  // reported as a total one. Continuing and reporting which ids went through
  // lets the caller retry exactly the rest; the user asked for all of them,
  // and each chunk is independent.
  const succeeded: string[] = []
  const failed: string[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    // An invoiced task never moves from here (see manualStatusProblem): the
    // filter skips it and it is reported as not updated.
    const { data: moved, error } = await admin
      .from('tasks')
      .update({ status: toStatus })
      .in('id', chunk)
      .not('status', 'in', `(${INVOICE_LOCKED_STATUSES.join(',')})`)
      .select('id')
    if (error) { failed.push(...chunk); continue }
    const done = new Set(((moved ?? []) as { id: string }[]).map(r => r.id))
    for (const id of chunk) (done.has(id) ? succeeded : failed).push(id)
  }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   null,
    action:     'status_changed',
    detail:     { bulk: true, count: succeeded.length, attempted: ids.length, to: toStatus },
  })

  // SYNC INTEGRITY! Only for rows that actually changed — re-syncing a task
  // whose update failed would write derived values from its unchanged status.
  const touched: (string | null | undefined)[] = []
  for (const id of succeeded) {
    await syncDraftInvoices(id)
    const scope = await readTaskScope(admin, id)
    touched.push(scope?.taskDate)
    await syncDerived(admin, scope, `bulk status → ${toStatus}`, guard.employeeId)
  }
  await bustAnalytics(...touched)

  // Mirror onto any promoted requests (no-op when none are linked). One read
  // per task, so for a bulk change it runs after the response; `after` keeps
  // the function alive until it is done, which starting it and leaving did not.
  if (succeeded.length) {
    const mirror = async () => {
      try { await syncRequestStatusFromTasks(succeeded, toStatus) } catch { /* never affects the save */ }
    }
    try { after(mirror) } catch { void mirror() }
  }

  return {
    ok: failed.length === 0,
    data: { succeeded, failed },
    error: failed.length ? `${failed.length} task${failed.length === 1 ? '' : 's'} could not be updated (invoiced tasks change only from their invoice)` : undefined,
  }
}

// ── Bulk assign employees ───────────────────────────────────────────────────
// Lighter-weight than the full "Assign team" modal (which also sets up
// per-employee group/parameter contribution splits) — this just sets which
// employees are on each selected task via task_assignments. Replaces each
// task's existing assignee set with the chosen one (== "reassign").

export async function serverBulkAssignEmployees(
  taskIds:     string[],
  employeeIds: string[],
): Promise<ActionResult<BulkRowOutcome>> {
  const guard = await requirePermission(PERMS.TASKS_ASSIGN)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!taskIds.length) return { ok: false, error: 'No tasks selected.' }

  const admin = createAdminClient()

  // Per task, not one delete + one insert across all of them.
  //
  // Reassignment is destructive-then-constructive and there is no transaction
  // here, so the old shape had a bad failure mode: the blanket DELETE would
  // succeed, the INSERT would fail, and every selected task was left with NO
  // assignees at all — reported only as "Bulk assign failed". Doing it one
  // task at a time bounds that to the single task that failed, and lets the
  // caller retry exactly those. The cost is two round trips per task instead
  // of two in total, which a selection of tens of tasks can afford.
  const succeeded: string[] = []
  const failed: string[] = []
  for (const taskId of taskIds) {
    const { error: delErr } = await admin.from('task_assignments').delete().eq('task_id', taskId)
    if (delErr) { failed.push(taskId); continue }
    if (employeeIds.length > 0) {
      const rows = employeeIds.map(employee_id => ({ task_id: taskId, employee_id }))
      const { error: insErr } = await admin.from('task_assignments').insert(rows)
      if (insErr) { failed.push(taskId); continue }
    }
    succeeded.push(taskId)
  }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   null,
    action:     'assigned',
    detail:     { bulk: true, taskCount: succeeded.length, attempted: taskIds.length, employeeIds },
  })

  return {
    ok: failed.length === 0,
    data: { succeeded, failed },
    error: failed.length ? `${failed.length} task${failed.length === 1 ? '' : 's'} could not be reassigned` : undefined,
  }
}

// ── Bulk delete (soft) ──────────────────────────────────────────────────────

export async function serverBulkDeleteTasks(
  tasks: { id: string; title: string }[],
): Promise<ActionResult<{ deletedAt: string }>> {
  const guard = await requirePermission(PERMS.TASKS_DELETE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!tasks.length) return { ok: false, error: 'No tasks selected.' }

  const admin = createAdminClient()
  const deletedAt = new Date().toISOString()
  const ids = tasks.map(t => t.id)

  // Scopes before deletion (see serverDeleteTask).
  const scopes = new Map<string, TaskScope | null>()
  for (const id of ids) scopes.set(id, await readTaskScope(admin, id))

  const CHUNK = 100
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const { error } = await admin.from('tasks').update({ deleted_at: deletedAt }).in('id', chunk)
    if (error) return { ok: false, error: error.message }
  }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   null,
    action:     'deleted',
    detail:     { bulk: true, count: tasks.length, titles: tasks.map(t => t.title).slice(0, 20) },
  })

  // SYNC INTEGRITY!
  for (const id of ids) {
    await syncDraftInvoices(id)
    await syncDerived(admin, scopes.get(id) ?? null, 'bulk delete', guard.employeeId)
  }
  await bustAnalytics(...[...scopes.values()].map(s => s?.taskDate))

  return { ok: true, data: { deletedAt } }
}

// ── Cancel task ───────────────────────────────────────────────────────────────

export interface CancelTaskInput {
  taskId:              string
  taskTitle:           string
  cancelledBy:         string
  notes:               string | null
  honorContributions:  boolean
  lossAmount:          number
  completionPct:       number
  recordCashbook:      boolean
  taskDate:            string
  clientName:          string | null
}

export async function serverCancelTask(
  input: CancelTaskInput,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  const { data: current } = await admin.from('tasks').select('status').eq('id', input.taskId).maybeSingle()
  if (!current) return { ok: false, error: 'Task not found.' }
  // Cancelling twice would write a second job-loss entry.
  if (current.status === 'cancelled') return { ok: false, error: 'It is already cancelled.' }
  const problem = manualStatusProblem(current.status, 'cancelled')
  if (problem) return { ok: false, error: problem }

  // The loss goes into the Cash Book on the task's date, so the month lock
  // applies here as it does on the Cash Book page. Checked before the task is
  // touched, so a refusal leaves it as it was.
  const recordLoss = input.recordCashbook && input.lossAmount > 0
  if (recordLoss) {
    const lockErr = await cashbookLockError(admin, [input.taskDate])
    if (lockErr) {
      return { ok: false, error: `${lockErr} The task was not cancelled. To cancel it without a Cash Book entry, untick the Cash Book box.` }
    }
  }

  const { data: cancelled, error: taskErr } = await admin.from('tasks').update({
    status:               'cancelled',
    cancelled_by:         input.cancelledBy,
    cancellation_notes:   input.notes || null,
    honor_contributions:  input.honorContributions,
    loss_amount:          input.lossAmount,
    completion_pct:       input.completionPct,
  }).eq('id', input.taskId).eq('status', current.status).select('id')
  if (taskErr) return { ok: false, error: taskErr.message }
  // No row matched: someone else moved the task after the read above. Stop
  // before the scores, the Cash Book loss entry and the request are touched.
  if (!cancelled?.length) return { ok: false, error: 'Someone else just changed this task. Reload and try again.' }

  if (!input.honorContributions) {
    await admin.from('contribution_scores').delete().eq('task_id', input.taskId)
  }

  // The task is cancelled by now. A loss entry that did not save is reported
  // at the end, after the rest of the cancellation has been carried through.
  let lossNotRecorded: string | null = null
  if (recordLoss) {
    const who = input.cancelledBy === 'client' ? 'Client cancellation'
      : input.cancelledBy === 'no_show' ? 'No-show' : 'Company decision'
    const desc = `[JOB LOSS] ${input.taskTitle}`
      + (input.clientName ? ` — ${input.clientName}` : '')
      + ` (${input.completionPct}% done, ${who})`
      + (input.notes ? ` — ${input.notes}` : '')
    // Written-off work is Cirqle's loss — company books. Deliberately NO
    // client_id: the auto_attach_expense_to_invoice trigger would rebill a
    // client-tagged outflow onto their draft invoice.
    // No `created_by`: that column marks hand-typed cash-book rows for the
    // per-entry ownership basis, and this write-off is machine-written.
    const lossRow = {
      type:        'outflow',
      amount_inr:  input.lossAmount,
      entry_date:  input.taskDate,
      description: desc,
      scope:       'company' as const,
    }
    const { error: lossErr } = await retryWithoutScope(strip =>
      admin.from('cashbook_entries').insert(strip ? withoutScope(lossRow) : lossRow)
    )
    if (lossErr) lossNotRecorded = lossErr.message || 'unknown error'
  }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   input.taskId,
    action:     'status_changed',
    detail:     {
      title:         input.taskTitle,
      from:          'active',
      to:            'cancelled',
      cancelled_by:  input.cancelledBy,
      loss_amount:   input.lossAmount,
    },
  })

  // Mirror onto any promoted requests (no-op when none are linked). Awaited:
  // started and left, it could be cut off when the response was sent.
  await syncRequestStatusFromTask(input.taskId, 'cancelled')

  // SYNC INTEGRITY!
  await syncDraftInvoices(input.taskId)
  // A cancelled task leaves every derived task's basis for its month.
  await syncDerived(admin, await readTaskScope(admin, input.taskId),
    `task ${input.taskTitle} cancelled`, guard.employeeId)
  await bustAnalytics(input.taskDate)

  revalidatePath(REVALIDATE)
  if (lossNotRecorded) {
    return {
      ok: true,
      warning: `The task is cancelled, but the loss was not recorded in the Cash Book (${lossNotRecorded}). Add it in the Cash Book by hand if it belongs there.`,
    }
  }
  return { ok: true }
}

/**
 * Packages this client has running on this date, for the task form's
 * "Part of package" picker.
 *
 * Read-only and unguarded beyond the page's own gate: it returns a name and a
 * currency, nothing a task editor cannot already see. Returns [] when the
 * client has no package, which is how the form knows to render nothing.
 */
export async function fetchClientPackages(
  clientId: string | null,
  taskDate: string | null,
): Promise<PackageOption[]> {
  // A server action is callable by anyone who can reach the app; without this
  // it handed any caller any client's package pricing (audit 2026-10-23).
  const guard = await requireAnyReadPermission([PERMS.TASKS_CREATE, PERMS.TASKS_EDIT])
  if (!guard.ok) return []
  const admin = createAdminClient()
  return activePackagesForClient(admin, clientId, taskDate)
}

/**
 * Link a freshly created task to the client's package, if one covers it.
 *
 * The Add Task form offers the picker, but nobody should have to use it: when
 * the client has an active package that includes the task's service, that IS
 * the answer. Called fire-and-forget right after an insert, so a task created
 * by someone who cannot even see pricing still lands inside the retainer
 * instead of quietly billing on its own.
 *
 * Guarded by tasks.create — the caller has just created a task. Never
 * overwrites a package the user picked themselves (see auto-link.ts).
 */
export async function serverAutoLinkTaskPackage(
  taskId: string,
): Promise<ActionResult<{ packageId: string | null }>> {
  const guard = await requirePermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const packageId = await autoLinkTaskPackage(admin, taskId)
  if (packageId) revalidatePath(REVALIDATE)
  return { ok: true, data: { packageId } }
}

/** One pickable upstream item — a queued request or a planned calendar piece. */
export interface PendingSource {
  kind: 'request' | 'calendar'
  id: string
  label: string            // "REQ-0042" or the plan month, for the row's badge
  title: string
  description: string
  serviceId: string | null
  dueDate: string | null
  /** Extra context for the row: request status, or the item's content type. */
  meta: string
}

/**
 * Everything for this client that is waiting to become a task — the Requests
 * inbox and the Social Calendar, in one list, for the optional picker in the
 * Add Task form.
 *
 * Permission-aware: each source is included only if the caller can already see
 * that module, so the picker can never become a side channel into work the
 * viewer is not allowed to open directly. Returns [] rather than an error when
 * the caller can see neither — the picker simply does not render.
 */
export async function fetchPendingSourcesForClient(
  clientId: string,
): Promise<ActionResult<PendingSource[]>> {
  const me = await loadCurrentUser()
  if (!me) return { ok: false, error: 'Not signed in.' }
  if (!clientId) return { ok: true, data: [] }

  const canSeeRequests = hasPermission(me, [PERMS.REQUESTS_VIEW, PERMS.REQUESTS_MANAGE, PERMS.REQUESTS_START])
  const canSeeCalendar = hasPermission(me, [PERMS.SOCIAL_VIEW, PERMS.SOCIAL_MANAGE])
  if (!canSeeRequests && !canSeeCalendar) return { ok: true, data: [] }

  const admin = createAdminClient()
  const out: PendingSource[] = []

  if (canSeeRequests) {
    try {
      const { data } = await admin.from('task_requests')
        .select('id, ref_no, title, description, design_plan, remarks, status, priority, due_date, service_id')
        .eq('client_id', clientId)
        .is('promoted_task_id', null)
        .in('status', ['submitted', 'under_review', 'approved'])
        .order('priority_rank', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true })
        .limit(50)
      for (const r of data || []) {
        const parts = [r.description, r.design_plan && `Design plan:\n${r.design_plan}`, r.remarks && `Remarks:\n${r.remarks}`]
        out.push({
          kind: 'request',
          id: r.id,
          label: `REQ-${String(r.ref_no ?? 0).padStart(4, '0')}`,
          title: r.title,
          description: parts.filter(Boolean).join('\n\n'),
          serviceId: r.service_id || null,
          dueDate: r.due_date || null,
          meta: r.status === 'submitted' ? 'New' : r.status.replace(/_/g, ' '),
        })
      }
    } catch { /* portal not migrated */ }
  }

  if (canSeeCalendar) {
    // task_id needs 20260825120000 — retry without it so a pending migration
    // still lists planned items (they just can't be filtered on direct-tasked
    // yet, and `status = 'planned'` already excludes those).
    for (const withTaskId of [true, false]) {
      const cols = 'id, title, content_type, platforms, caption, notes, scheduled_date, scheduled_end_date, ' +
        'variants, reference_url, reference_urls, caption_canvas, service_id, status, request_id' +
        (withTaskId ? ', task_id' : '') +
        ', calendar:social_calendars!inner(id, title, month, client_id, status)'
      const { data, error } = await admin.from('social_calendar_items')
        .select(cols)
        .eq('calendar.client_id', clientId)
        .neq('calendar.status', 'archived')
        .eq('status', 'planned')
        .is('request_id', null)
        .order('scheduled_date', { ascending: true, nullsFirst: false })
        .limit(50)
      if (error) { if (withTaskId) continue; break }
      for (const it of (data || []) as any[]) {
        if (withTaskId && it.task_id) continue
        const cal = Array.isArray(it.calendar) ? it.calendar[0] : it.calendar
        out.push({
          kind: 'calendar',
          id: it.id,
          label: cal?.month ? new Date(`${String(cal.month).slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : 'Plan',
          title: it.title,
          description: composeRequestDescription({
            title: it.title, contentType: it.content_type, platforms: it.platforms || [],
            scheduledDate: it.scheduled_date, scheduledEndDate: it.scheduled_end_date,
            caption: it.caption, notes: it.notes,
            calendarTitle: cal?.title, variants: it.variants,
            referenceUrls: it.reference_urls?.length ? it.reference_urls : (it.reference_url ? [it.reference_url] : []),
            captionCanvas: sanitizeCaptionCanvas(it.caption_canvas),
          }),
          serviceId: it.service_id || null,
          dueDate: it.scheduled_date || null,
          meta: contentTypeWithVariants(it.content_type, it.variants),
        })
      }
      break
    }
  }

  return { ok: true, data: out }
}

// ── Price a task that was saved without one ───────────────────────────────────

/**
 * Add Task and Duplicate call this right after creating a task: someone who
 * cannot see prices saves it at ₹0, and a derived task stays at ₹0 until its
 * rule is worked out.
 *
 * A server action can be called directly, with any arguments, so it takes only
 * the task's id: client, service and quantity are read from the task row. It
 * needs the permission that creating or editing a task needs, and it never
 * replaces a price the task already has (changing one is an edit:
 * serverSaveTask). Server code prices through lib/tasks/fill-billing instead.
 */
export async function serverFillTaskBilling(taskId: string): Promise<ActionResult> {
  const guard = await requireAnyPermission([PERMS.TASKS_CREATE, PERMS.TASKS_EDIT])
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('tasks')
    .select('client_id, service_id, quantity, billing_mode, billing_amount, billing_amount_inr')
    .eq('id', taskId)
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: 'Task not found.' }
  const task = data as {
    client_id: string | null; service_id: string | null; quantity: number | null
    billing_mode: string | null; billing_amount: number | null; billing_amount_inr: number | null
  }

  // A derived task's amount belongs to its rule, so working it out again
  // replaces nothing anyone chose.
  const alreadyPriced = Boolean(Number(task.billing_amount) || Number(task.billing_amount_inr))
  if (alreadyPriced && !isDerivedTask(task)) return { ok: true }

  await fillTaskBilling(taskId, task.client_id, task.service_id, task.quantity ?? 1)
  return { ok: true }
}

// ── Inline task update (for table edits) ──────────────────────────────────────

/**
 * The only columns the table's inline edit may write. A server action can be
 * called with any arguments, so anything else (status, referral, deleted_at,
 * package, task number…) is dropped here; those have their own guarded paths.
 */
export interface InlineTaskUpdates {
  title?: string
  client_id?: string | null
  service_id?: string | null
  task_date?: string | null
  billing_amount?: number
}
const INLINE_COLUMNS = ['title', 'client_id', 'service_id', 'task_date', 'billing_amount'] as const

export async function serverInlineTaskUpdate(
  taskId: string,
  input: InlineTaskUpdates,
  currencyForInrConversion?: string
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const updates: Record<string, unknown> = {}
  for (const col of INLINE_COLUMNS) {
    if (input?.[col] !== undefined) updates[col] = input[col]
  }
  if (!Object.keys(updates).length) return { ok: false, error: 'Nothing to save.' }

  const admin = createAdminClient()

  if (updates.billing_amount !== undefined) {
    const amount = Number(updates.billing_amount)
    if (!Number.isFinite(amount) || amount < 0) return { ok: false, error: 'Enter a valid amount.' }
    updates.billing_amount = amount
    // Prices are only for people who can see them.
    if (!hasPermission(await loadCurrentUser(), PERMS.TASKS_VIEW_PRICING)) {
      return { ok: false, error: 'You do not have permission to change prices.' }
    }
    const { data: cur } = await admin.from('tasks').select('status, currency').eq('id', taskId).maybeSingle()
    const row = cur as { status?: string; currency?: string | null } | null
    if (isInvoiceLocked(row?.status)) {
      return { ok: false, error: 'This task is already invoiced; change the amount on the invoice instead.' }
    }
    // The task's own currency, so the rupee value is never left stale.
    updates.billing_amount_inr = await toInr(admin, amount, row?.currency ?? currencyForInrConversion)
  }

  const scopeBefore = await readTaskScope(admin, taskId)

  // A derived task's amount is computed from its rule — typing over it in the
  // table would be silently undone by the next recompute, so say so instead.
  if (updates.billing_amount !== undefined && scopeBefore?.billingMode === 'percent_of_services') {
    return {
      ok: false,
      error: 'This task’s amount is calculated from its source services. Edit the percentage or lock it with an override instead.',
    }
  }

  const { error } = await admin.from('tasks').update(updates).eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  // Sync Integrity!
  await syncDraftInvoices(taskId)
  await recalcTaskCommissions(taskId, guard.employeeId)
  const scopeAfter = await readTaskScope(admin, taskId)
  try {
    await resyncDerivedForMovedTask(
      admin as never, scopeBefore, scopeAfter ?? {}, 'source task edited', guard.employeeId,
    )
  } catch { /* best-effort */ }
  // Both sides: an inline date edit moves value out of one month and into
  // another, and clearing only the new month leaves the old one overstated.
  await bustAnalytics(scopeBefore?.taskDate, scopeAfter?.taskDate)

  return { ok: true }
}

// ── Full task update (replaces browser-client update in TaskEditModal) ───────

export interface SaveTaskInput {
  taskId:       string
  taskNumber?:  number | null
  title:        string
  description:  string | null
  clientId:     string | null
  serviceId:    string | null
  status:       string
  billingAmount?: number
  billingAmountInr?: number
  quantity?:    number
  currency?:    string
  taskDate:     string | null
  /**
   * Package this task is delivered under, or null for "bill separately".
   * `undefined` means "leave as-is" — only a surface that actually shows the
   * picker should send it, so a form without one cannot silently unlink a task.
   */
  packageId?:   string | null
  /**
   * Derived-billing rule ("30% of Social Media Poster this month"). When
   * present the server computes the amount from it and IGNORES billingAmount —
   * a client-side sum must never be able to overwrite the computed figure.
   */
  billingRule?: unknown
  /**
   * false = waived: the client is not charged, but the task keeps its
   * Pricing-Matrix amount so commission and internal value are unaffected.
   * `undefined` means "leave as-is", like packageId.
   */
  isBillable?: boolean
  /** Why it was waived. Cleared automatically when the task is billable. */
  noChargeReason?: string | null
  /**
   * Spend one included slot of this service on the task, though the task is a
   * different service — a cover coming out of the committed posters. Coverage
   * only; never touches the price. `undefined` = leave as-is.
   */
  countsAsServiceId?: string | null
}

export async function serverSaveTask(
  input: SaveTaskInput,
): Promise<ActionResult<any>> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  const scopeBefore = await readTaskScope(admin, input.taskId)

  // ── Status and invoiced tasks ──────────────────────────────────────────────
  // Same rule as the row dropdown: an invoiced task keeps its status and its
  // billed figures; those change only from the invoice.
  const { data: currentRow, error: readErr } = await admin
    .from('tasks').select('status').eq('id', input.taskId).maybeSingle()
  if (readErr) return { ok: false, error: readErr.message }
  if (!currentRow) return { ok: false, error: 'Task not found.' }
  const statusProblem = manualStatusProblem(currentRow.status, input.status)
  if (statusProblem) return { ok: false, error: statusProblem }
  const invoiced = isInvoiceLocked(currentRow.status)
  if (invoiced) {
    input = { ...input, billingAmount: undefined, billingAmountInr: undefined, quantity: undefined, currency: undefined, billingRule: undefined }
  }
  // Only someone who can see prices may set one.
  if (input.billingAmount !== undefined && !hasPermission(await loadCurrentUser(), PERMS.TASKS_VIEW_PRICING)) {
    input = { ...input, billingAmount: undefined, billingAmountInr: undefined, currency: undefined }
  }

  // ── Derived billing ────────────────────────────────────────────────────────
  // Validate the rule up front through the single gate, so a malformed rule
  // can never reach the database.
  let ruleJson: unknown | undefined
  let isDerived = scopeBefore?.billingMode === 'percent_of_services'
  if (input.billingRule !== undefined) {
    const parsed = parseBillingRule(input.billingRule)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    ruleJson = parsed.rule
    isDerived = true
  }

  // A derived task ignores any incoming amount — see SaveTaskInput.billingRule.
  const acceptAmount = !isDerived && input.billingAmount !== undefined
  const billingInr = acceptAmount
    ? await toInr(admin, input.billingAmount!, input.currency)
    : undefined

  // ── Quantity changed, but no amount came with it ───────────────────────────
  // An editor without pricing visibility sends the new quantity and NO billing
  // fields — correctly, since they must not be able to set an amount they
  // cannot see. Left there, the task kept the old amount: one creative's price
  // for two creatives' work. Three tasks reached production that way and two
  // were invoiced.
  //
  // Scale the existing amount by the quantity ratio (see
  // rescaleAmountForQuantity) rather than re-pricing from the matrix, so a
  // negotiated rate or a variant's percentage survives untouched. Derived
  // tasks are excluded: their amount comes from their rule, and syncDerived
  // recomputes it below.
  let rescaled: { amount: number; inr: number } | null = null
  if (!acceptAmount && !isDerived && input.quantity !== undefined) {
    const { data: before } = await admin
      .from('tasks')
      .select('quantity, billing_amount, billing_override, currency')
      .eq('id', input.taskId)
      .maybeSingle()
    const prev = before as {
      quantity?: number | null; billing_amount?: number | null
      billing_override?: boolean | null; currency?: string | null
    } | null
    // An explicit manual override is a decision about the total, not a rate;
    // scaling it would silently undo what someone deliberately typed.
    if (prev && !prev.billing_override) {
      const next = rescaleAmountForQuantity({
        currentAmount: prev.billing_amount,
        currentQuantity: prev.quantity,
        nextQuantity: input.quantity,
      })
      if (next !== null) {
        rescaled = { amount: next, inr: await toInr(admin, next, prev.currency ?? undefined) }
      }
    }
  }

  const updates: Record<string, unknown> = {
    ...(input.taskNumber != null ? { task_number: input.taskNumber } : {}),
    title:              input.title,
    description:        input.description,
    client_id:          input.clientId || null,
    service_id:         input.serviceId || null,
    status:             input.status,
    ...(acceptAmount ? { billing_amount: input.billingAmount } : {}),
    ...(billingInr !== undefined ? { billing_amount_inr: billingInr } : {}),
    ...(rescaled ? { billing_amount: rescaled.amount, billing_amount_inr: rescaled.inr } : {}),
    ...(ruleJson !== undefined ? { billing_mode: 'percent_of_services', billing_rule: ruleJson } : {}),
    ...(input.quantity         !== undefined ? { quantity:           input.quantity } : {}),
    ...(input.currency         !== undefined ? { currency:           input.currency } : {}),
    ...(input.packageId        !== undefined ? { package_id:         input.packageId } : {}),
    // Waiving changes INVOICING only — the amount above is untouched, so the
    // designer's commission on a free job is the same as on a paid one.
    ...(input.isBillable       !== undefined ? {
      is_billable:      input.isBillable,
      no_charge_reason: normalizeNoChargeReason(input.isBillable, input.noChargeReason),
    } : {}),
    ...(input.countsAsServiceId !== undefined
      ? { package_counts_as_service_id: input.countsAsServiceId || null } : {}),
    task_date:          input.taskDate || null,
  }

  // Two columns that may predate their migrations; each retry drops only its
  // own, so the save always lands even on a half-migrated database.
  const { data, error } = await retryWithoutColumn('package_counts_as_service_id', stripCounts =>
    retryWithoutNoChargeReason(stripReason => {
      let payload: Record<string, unknown> = updates
      if (stripReason) payload = withoutNoChargeReason(payload)
      if (stripCounts) payload = withoutColumn(payload, 'package_counts_as_service_id')
      return admin
        .from('tasks')
        .update(payload)
        .eq('id', input.taskId)
        .select('*, client:clients(id, name, code), service:services!service_id(id, name)')
        .single()
    }))

  if (error) return { ok: false, error: error.message }

  // A Cirqle brand belongs to internal work only: a task given a client sheds
  // it (client work takes its brand from the service). Best-effort — the
  // column arrives with migration 20261122100000.
  if (input.clientId) {
    await admin.from('tasks').update({ brand_id: null }).eq('id', input.taskId).not('brand_id', 'is', null)
      .then(null, () => { /* not migrated */ })
  }

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   input.taskId,
    action:     'updated',
    detail:     { title: input.title },
  })

  // Derived billing: recompute THIS task from its (possibly new) rule, then
  // refresh anything billing off it — including the scope it just left, or an
  // old month's handling fee keeps counting a task that moved away.
  try {
    if (isDerived) {
      await recomputeDerivedTask(admin as never, input.taskId, 'rule saved', guard.employeeId)
    }
    await resyncDerivedForMovedTask(
      admin as never, scopeBefore, await readTaskScope(admin, input.taskId) ?? {},
      `task ${input.title} saved`, guard.employeeId,
    )
  } catch { /* best-effort — never fail the save over derived billing */ }

  // SYNC INTEGRITY!
  await syncDraftInvoices(input.taskId)
  await recalcTaskCommissions(input.taskId, guard.employeeId)
  // Only when the status really moved. The edit form always sends the status,
  // and re-mirroring an unchanged "delivered" wiped a client's revision
  // request and emailed them "delivered" a second time.
  if (input.status && input.status !== currentRow.status) await syncRequestStatusFromTask(input.taskId, input.status)

  await bustAnalytics(scopeBefore?.taskDate, input.taskDate)

  // Auto-recalculate pending payroll for this task's month
  if (input.taskDate) {
    const taskDate = new Date(input.taskDate)
    const month = taskDate.getMonth() + 1
    const year = taskDate.getFullYear()
    // Fire-and-forget; don't block task save if payroll recalc fails
    void recalculatePayrollForMonth({ month, year, source: 'task_edit' }).catch(() => {
      // Silently ignore payroll errors; task save succeeded
    })
  }

  return { ok: true, data }
}

export async function logTaskCreated(
  taskId:    string,
  taskTitle: string,
  taskNumber: number | null,
): Promise<void> {
  const guard = await requirePermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'created',
    detail:     { title: taskTitle, task_number: taskNumber },
  })
}

/**
 * Possible-duplicate check for the Add Task form: is there already a task
 * with this exact title for this client (or, for internal work, another
 * internal task), created within the last `windowHours`? Surfaced as a
 * non-blocking warning so two people creating the same task without knowing
 * about each other — whether a minute apart or later the same day — notice
 * before duplicating work.
 *
 * Server-side because activity_logs has no browser-readable RLS policy
 * (service-role-only) — the actor of the original "created" event can only
 * be resolved here. Returns the actor's employee id only; the caller
 * resolves display name locally so the live reveal-names toggle is honoured.
 */
export async function checkPossibleDuplicateTask(
  title: string,
  clientId: string | null,
  windowHours = 24,
): Promise<ActionResult<{ taskNumber: number | null; createdByEmployeeId: string | null; minutesAgo: number } | null>> {
  const guard = await requirePermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const trimmed = title.trim()
  if (trimmed.length < 3) return { ok: true, data: null }

  const admin = createAdminClient()
  const cutoff = new Date(Date.now() - windowHours * 60 * 60_000).toISOString()

  let q = admin
    .from('tasks')
    .select('id, task_number, created_at')
    .ilike('title', trimmed)
    .is('deleted_at', null)
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false })
    .limit(1)
  q = clientId ? q.eq('client_id', clientId) : q.is('client_id', null)
  const { data: task } = await q.maybeSingle()
  if (!task) return { ok: true, data: null }

  const { data: log } = await admin
    .from('activity_logs')
    .select('actor_id')
    .eq('entity_type', 'task')
    .eq('entity_id', task.id)
    .eq('action', 'created')
    .maybeSingle()

  return {
    ok: true,
    data: {
      taskNumber: task.task_number ?? null,
      createdByEmployeeId: log?.actor_id ?? null,
      minutesAgo: Math.max(0, Math.round((Date.now() - new Date(task.created_at).getTime()) / 60_000)),
    },
  }
}

/**
 * Record a team-assignment change on the task's activity timeline.
 * Called fire-and-forget from the client after assignments are saved.
 */
export async function logTaskAssignment(
  taskId: string,
  detail?: { employees?: string[]; title?: string },
): Promise<void> {
  const guard = await requirePermission(PERMS.TASKS_ASSIGN)
  if (!guard.ok) return

  void logActivity({
    actorId:    guard.employeeId,
    entityType: 'task',
    entityId:   taskId,
    action:     'assigned',
    detail:     detail ?? null,
  })
}

// ── Derived billing: rule controls ───────────────────────────────────────────
// A derived task ("Social Media Handling = 30% of posters") recomputes itself
// whenever its sources move. These actions are the manual controls over that:
// lock an agreed figure, force a recompute, or pause/archive a standing rule.

/** Read + validate a task's rule, or explain why it isn't usable. */
async function loadRule(
  admin: ReturnType<typeof createAdminClient>,
  taskId: string,
): Promise<{ ok: true; rule: import('@/lib/tasks/derived-billing').BillingRule } | { ok: false; error: string }> {
  const { data } = await admin.from('tasks').select('billing_mode, billing_rule').eq('id', taskId).maybeSingle()
  if (!data) return { ok: false, error: 'Task not found.' }
  if (!isDerivedTask(data as { billing_mode?: string | null })) {
    return { ok: false, error: 'This task is not billed from other services.' }
  }
  const parsed = parseBillingRule((data as { billing_rule?: unknown }).billing_rule)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  return { ok: true, rule: parsed.rule }
}

/**
 * Lock the amount to a manually agreed figure, or unlock it.
 *
 * Locking stops automatic recalculation while leaving the rule intact, so the
 * agreed number survives source edits; unlocking recomputes immediately, so the
 * task never sits on a stale figure after the lock is lifted.
 */
export async function serverSetDerivedOverride(
  taskId: string,
  amount: number | null,
  note?: string | null,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const loaded = await loadRule(admin, taskId)
  if (!loaded.ok) return { ok: false, error: loaded.error }

  const next = {
    ...loaded.rule,
    override: amount == null ? null : {
      amount, note: note ?? null,
      at: new Date().toISOString(), by: guard.employeeId ?? null,
    },
  }
  const parsed = parseBillingRule(next)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const { error } = await admin.from('tasks').update({ billing_rule: parsed.rule }).eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  if (amount == null) {
    // Unlocked → bring the amount back in line with the sources right away.
    await recomputeDerivedTask(admin as never, taskId, 'override removed', guard.employeeId)
  } else {
    const inr = await toInr(admin, amount, undefined)
    await admin.from('tasks').update({ billing_amount: amount, billing_amount_inr: inr }).eq('id', taskId)
    await syncDraftInvoices(taskId)
    await recalcTaskCommissions(taskId, guard.employeeId)
    void logActivity({
      actorId: guard.employeeId, entityType: 'task', entityId: taskId,
      action: 'billing_overridden', detail: { amount, note: note ?? null },
    })
  }

  await bustAnalyticsForTasks(admin, [taskId])
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/** "Recalculate now" — for checking a figure without waiting for a source edit. */
export async function serverRecalculateDerivedTask(
  taskId: string,
): Promise<ActionResult<{ changed: boolean; basisCount: number; amountInr: number }>> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const res = await recomputeDerivedTask(admin as never, taskId, 'manual recalculate', guard.employeeId)
  if (!res.ok) {
    const why: Record<string, string> = {
      'locked': 'The amount is locked by a manual override — unlock it to recalculate.',
      'billed': 'This task has been invoiced, so its amount is final.',
      'payroll-finalized': 'Payroll for this month is finalized, so the amount is final.',
      'not-derived': 'This task is not billed from other services.',
      'invalid-rule': 'The billing rule could not be read.',
      'not-found': 'Task not found.',
    }
    return { ok: false, error: why[res.reason ?? ''] ?? 'Could not recalculate.' }
  }

  if (res.changed) await bustAnalyticsForTasks(admin, [taskId])
  revalidatePath(REVALIDATE)
  return {
    ok: true,
    data: { changed: !!res.changed, basisCount: res.basisCount ?? 0, amountInr: res.toInr ?? 0 },
  }
}

/**
 * Pause / resume / archive a standing rule.
 *
 * Archive rather than delete: past months' tasks, invoice lines and earnings
 * stay exactly as billed, and the rule can be brought back. Archiving implies
 * paused — a rule that isn't generating shouldn't quietly keep recomputing.
 */
export async function serverSetDerivedRuleState(
  taskId: string,
  state: 'active' | 'paused' | 'archived',
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const loaded = await loadRule(admin, taskId)
  if (!loaded.ok) return { ok: false, error: loaded.error }

  const parsed = parseBillingRule({
    ...loaded.rule,
    paused: state !== 'active',
    archivedAt: state === 'archived' ? (loaded.rule.archivedAt ?? new Date().toISOString()) : null,
  })
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const { error } = await admin.from('tasks').update({ billing_rule: parsed.rule }).eq('id', taskId)
  if (error) return { ok: false, error: error.message }

  void logActivity({
    actorId: guard.employeeId, entityType: 'task', entityId: taskId,
    action: 'billing_rule_state', detail: { state },
  })

  if (state === 'active') {
    await recomputeDerivedTask(admin as never, taskId, 'rule resumed', guard.employeeId)
    await bustAnalyticsForTasks(admin, [taskId])
  }

  revalidatePath(REVALIDATE)
  return { ok: true }
}

// ── Derived billing: rule templates ──────────────────────────────────────────
// A template is a rule SHAPE with no client — "Handling, 30% of posters" —
// so one row serves every client.

export interface RuleTemplate { id: string; name: string; rule: unknown }

export async function listBillingRuleTemplates(): Promise<ActionResult<RuleTemplate[]>> {
  const guard = await requireReadPermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  try {
    const { data } = await admin
      .from('billing_rule_templates')
      .select('id, name, rule')
      .is('archived_at', null)
      .order('name')
    return { ok: true, data: (data ?? []) as RuleTemplate[] }
  } catch {
    return { ok: true, data: [] }   // pre-migration → no templates, no error
  }
}

export async function saveBillingRuleTemplate(
  name: string,
  rule: unknown,
): Promise<ActionResult<{ id: string }>> {
  const guard = await requirePermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!name?.trim()) return { ok: false, error: 'Give the template a name.' }

  const parsed = parseBillingRule(rule)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const admin = createAdminClient()
  // Templates are rule shapes, not instances — never carry a lock or a
  // paused/archived state into one.
  const shape = { ...parsed.rule, override: null, paused: false, archivedAt: null }
  const { data, error } = await admin.from('billing_rule_templates')
    .insert({ name: name.trim(), rule: shape, created_by: guard.employeeId })
    .select('id').single()
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: { id: (data as { id: string }).id } }
}

/** Archive, never delete — what past rules were created from stays answerable. */
export async function archiveBillingRuleTemplate(id: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.TASKS_CREATE)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { error } = await admin.from('billing_rule_templates')
    .update({ archived_at: new Date().toISOString() }).eq('id', id)
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}
