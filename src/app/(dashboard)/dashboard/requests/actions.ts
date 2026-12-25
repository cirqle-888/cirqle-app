'use server'

/**
 * Requests Inbox — staff actions. Gated on the requests.* permission keys.
 * Status milestones that are external-facing log client/agency-visible
 * activity; everything else stays internal. Completed/Delivered fire the
 * minimal requester email (design §10).
 */

import { after } from 'next/server'
import { syncRequestStatusFromTask } from '@/lib/requests/task-sync'
import { revalidatePath } from 'next/cache'
import { normalizeContentBrief, contentBriefToText, type ContentBrief, type ContentBriefDraft } from '@/lib/content-brief'
import { suggestContentType } from '@/lib/social/plan'
import { getCompanySettings } from '@/lib/settings/company-settings'
import { createAdminClient } from '@/lib/supabase/admin'
import { logActivity } from '@/lib/activity/log'
import { requestDeleteBlocker, DELETE_LIMIT } from '@/lib/requests/delete-rules'
import { requirePermission, requireReadPermission, resolveCurrentEmployeeId, loadCurrentUser } from '@/lib/permissions/check'
import { financialVisibility } from '@/lib/permissions/strip'
import { PERMS } from '@/lib/permissions/keys'
import {
  setRequestStatus, logRequestActivity, requestStatusFromTask, type RequestStatus,
} from '@/lib/requests/core'
import { notifyRequesterStatus } from '@/lib/requests/notify'
import { setTaskStatus } from '@/lib/mcp/ops-actions'
import type { BoardTaskStatus } from '@/lib/requests/board-move'
import { normalizeTaskTitle } from '@/lib/utils/title-case'
import { aiParse, findClient, findService, normalizeDate } from '@/lib/ai/request-capture'
import {
  REQUEST_KIND_CHECKLIST, REQUEST_KIND_REQUEST,
  isChecklistRequest, type RequestKind,
} from '@/lib/requests/kind'
import { detachSharedThreads } from '@/lib/chat/work-thread-db'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }
const REVALIDATE = '/dashboard/requests'

/** Map each staff status action to the permission it needs. */
const STATUS_PERM: Partial<Record<RequestStatus, string>> = {
  under_review:        PERMS.REQUESTS_REVIEW,
  approved:            PERMS.REQUESTS_REVIEW,
  rejected:            PERMS.REQUESTS_REVIEW,
  waiting_for_content: PERMS.REQUESTS_MANAGE,
  revision_requested:  PERMS.REQUESTS_MANAGE,
  in_progress:         PERMS.REQUESTS_MANAGE,   // manual "Reopen" override (no-task requests)
  completed:           PERMS.REQUESTS_MANAGE,
  delivered:           PERMS.REQUESTS_MANAGE,
  archived:            PERMS.REQUESTS_MANAGE,
  cancelled:           PERMS.REQUESTS_MANAGE,   // "cancel anytime" (needs migration 20260612120000)
  submitted:           PERMS.REQUESTS_MANAGE,   // unarchive → back to the New tab
}

export async function setRequestStatusAction(
  requestId: string, status: RequestStatus,
): Promise<ActionResult> {
  const perm = STATUS_PERM[status]
  if (!perm) return { ok: false, error: 'This status is set by the system.' }
  const guard = await requirePermission(perm)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const ok = await setRequestStatus(admin, requestId, status, { type: 'admin', id: guard.employeeId, label: 'Cirqle' })
  if (!ok) return { ok: false, error: 'Could not update the request status.' }

  // Milestone emails (fire-and-forget).
  if (status === 'completed' || status === 'delivered') {
    const { data: req } = await admin
      .from('task_requests')
      .select('id, ref_no, title, track_token, source, client_id, agency_id, submitter_email')
      .eq('id', requestId).single()
    if (req) after(() => notifyRequesterStatus(req as any, status))
  }

  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Bulk status change — loops setRequestStatusAction per request rather than
 * writing a separate bulk SQL path, so every per-row side effect (milestone
 * emails on completed/delivered, activity logging, permission check per
 * target status) stays IDENTICAL to the single-request action. Returns which
 * ids failed (if any) so the UI can report a partial-failure count.
 */
export async function bulkSetRequestStatus(
  requestIds: string[], status: RequestStatus,
): Promise<ActionResult<{ succeeded: string[]; failed: string[] }>> {
  if (!requestIds.length) return { ok: false, error: 'No requests selected.' }
  const succeeded: string[] = []
  const failed: string[] = []
  for (const id of requestIds) {
    const res = await setRequestStatusAction(id, status)
    if (res.ok) succeeded.push(id)
    else failed.push(id)
  }
  return { ok: failed.length === 0, data: { succeeded, failed }, error: failed.length ? `${failed.length} could not be updated` : undefined }
}

/** Bulk assign/reassign — same reuse approach as bulkSetRequestStatus. */
export async function bulkAssignRequestEmployee(
  requestIds: string[], employeeId: string | null, employeeName?: string | null,
): Promise<ActionResult<{ succeeded: string[]; failed: string[] }>> {
  if (!requestIds.length) return { ok: false, error: 'No requests selected.' }
  const succeeded: string[] = []
  const failed: string[] = []
  for (const id of requestIds) {
    const res = await assignRequestEmployee(id, employeeId, employeeName)
    if (res.ok) succeeded.push(id)
    else failed.push(id)
  }
  return { ok: failed.length === 0, data: { succeeded, failed }, error: failed.length ? `${failed.length} could not be updated` : undefined }
}

/**
 * AI Capture — parse pasted free text (a WhatsApp message, an email, a
 * dictated note) into request fields and pre-fill the New Request form.
 * Deliberately does NOT create the request itself — returns matched
 * client/service so staff can review and edit before submitting through the
 * normal createManualRequest path. Reuses the exact same aiParse/findClient/
 * findService the iOS Shortcuts API uses (src/lib/ai/request-capture.ts),
 * not a second implementation.
 */
export async function aiCaptureRequest(text: string): Promise<ActionResult<{
  title: string
  description: string
  clientId: string | null
  clientName: string | null
  clientMatched: boolean
  serviceId: string | null
  serviceName: string | null
  dueDate: string | null
}>> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const trimmed = text.trim()
  if (!trimmed) return { ok: false, error: 'Paste some text first.' }

  let parsed: { client?: string; title?: string; service?: string; dueDate?: string }
  try {
    parsed = await aiParse(trimmed)
  } catch (e: any) {
    return { ok: false, error: e?.message || 'AI parsing failed.' }
  }

  const admin = createAdminClient()
  const [client, service] = await Promise.all([
    findClient(admin, parsed.client),
    findService(admin, parsed.service),
  ])

  return {
    ok: true,
    data: {
      title: parsed.title || trimmed.slice(0, 80),
      description: trimmed,
      clientId: client?.id || null,
      clientName: client?.name || parsed.client || null,
      clientMatched: !!client,
      serviceId: service?.id || null,
      serviceName: service?.name || parsed.service || null,
      dueDate: normalizeDate(parsed.dueDate),
    },
  }
}

/** Staff opened a request — clears the "new external activity" indicator. */
export async function markRequestViewed(requestId: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_VIEW)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  await admin.from('task_requests')
    .update({ last_staff_viewed_at: new Date().toISOString() })
    .eq('id', requestId)
  return { ok: true }
}

/** Full timeline (internal view) — all visibilities. */
export async function getRequestTimeline(requestId: string): Promise<ActionResult<{ rows: any[]; revisions: any[] }>> {
  const guard = await requireReadPermission(PERMS.REQUESTS_VIEW)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const [acts, revs] = await Promise.all([
    admin.from('request_activity')
      .select('id, actor_type, actor_label, action, visibility, detail, created_at')
      .eq('request_id', requestId).order('created_at', { ascending: false }).limit(200),
    admin.from('request_revisions')
      .select('id, requested_by_type, note, link, status, created_at')
      .eq('request_id', requestId).order('created_at', { ascending: false }),
  ])
  return { ok: true, data: { rows: acts.data || [], revisions: revs.data || [] } }
}

/** Post a requester-visible update ("Waiting for your content…"). */
export async function postExternalUpdate(
  requestId: string, message: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const msg = (message || '').trim()
  if (!msg) return { ok: false, error: 'Write a message first.' }

  const admin = createAdminClient()
  const { data: req } = await admin.from('task_requests').select('source').eq('id', requestId).single()
  if (!req) return { ok: false, error: 'Request not found.' }

  const posted = await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'note',
    visibility: req.source === 'agency' ? 'agency' : 'client',
    detail: { message: msg.slice(0, 1000) },
  })
  // The screen says "visible to the requester"; do not say so when it was not saved.
  if (!posted) return { ok: false, error: 'Could not post the update. Try again.' }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Append an internal-only log note to the request timeline (Odoo-style comment).
 * Visibility is always 'internal' — never reaches the client/agency portal, so
 * the external-projection invariant holds. The note is attributed to the acting
 * staff member's CQID so the timeline shows who wrote what.
 */
export async function postRequestNote(
  requestId: string, note: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const msg = (note || '').trim()
  if (!msg) return { ok: false, error: 'Write a note first.' }

  const admin = createAdminClient()
  // Resolve the actor's CQID for the timeline label (internal-only, so safe).
  let label = 'Cirqle'
  try {
    const { data: emp } = await admin.from('employees').select('cqid').eq('id', guard.employeeId).single()
    if (emp?.cqid) label = emp.cqid
  } catch { /* fall back to 'Cirqle' */ }

  const posted = await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: label,
    action: 'note', visibility: 'internal',
    detail: { message: msg.slice(0, 1000) },
  })
  if (!posted) return { ok: false, error: 'Could not save the note. Try again.' }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/** Internal-only note (never visible externally). */
export async function updateInternalNotes(
  requestId: string, notes: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('task_requests')
    .update({ internal_notes: (notes || '').trim() || null, updated_at: new Date().toISOString() })
    .eq('id', requestId)
  if (error) return { ok: false, error: error.message }
  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'internal_note_updated', visibility: 'internal',
  })
  return { ok: true }
}

/**
 * Rename a request. The title is normalised exactly as a task title is
 * (normalizeTaskTitle: spacing tidied, Title Case, acronyms and brand
 * capitals kept), and the change is logged internally as old → new.
 *
 * A linked task keeps its own title: it may have been renamed on purpose,
 * and its invoice line reads from it.
 */
export async function updateRequestTitle(
  requestId: string, rawTitle: string,
): Promise<ActionResult<{ title: string }>> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const title = normalizeTaskTitle(rawTitle)
  if (!title) return { ok: false, error: 'Title is required.' }

  const admin = createAdminClient()
  const { data: before, error: loadErr } = await admin.from('task_requests')
    .select('id, title').eq('id', requestId).maybeSingle()
  if (loadErr) return { ok: false, error: loadErr.message }
  if (!before) return { ok: false, error: 'Request not found.' }
  if (before.title === title) return { ok: true, data: { title } }

  const { error } = await admin.from('task_requests')
    .update({ title, updated_at: new Date().toISOString() })
    .eq('id', requestId)
  if (error) return { ok: false, error: error.message }

  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'field_changed', visibility: 'internal',
    detail: { field: 'title', from: before.title, to: title },
  })
  revalidatePath(REVALIDATE)
  return { ok: true, data: { title } }
}

/**
 * Promotion (design §5): called AFTER the prefilled Add Task modal actually
 * creates the task. Links the request to the task, sets status = started,
 * logs the promotion (internal) + Started milestone (requester-visible),
 * and fires the "started" email.
 */
export async function markRequestPromoted(
  requestId: string, taskId: string, taskNumber: number | null,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_START)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data: req, error } = await admin
    .from('task_requests')
    .select('id, ref_no, title, status, source, track_token, client_id, agency_id, submitter_email, promoted_task_id, assigned_employee_id, kind')
    .eq('id', requestId).single()
  if (error || !req) return { ok: false, error: 'Request not found.' }
  if (req.promoted_task_id) return { ok: false, error: 'This request was already promoted.' }
  // Complimentary and setup work has no price and is not shown to the client:
  // promoting one would put ₹0 work into the billing pipeline and email them
  // that their request had started. Tick it off on the board instead.
  if (isChecklistRequest(req as { kind?: string | null })) {
    return { ok: false, error: 'Complimentary work does not become a task — mark it done on the board instead.' }
  }

  const { data: promoted, error: upErr } = await admin.from('task_requests').update({
    promoted_task_id: taskId,
    promoted_at: new Date().toISOString(),
    promoted_by: guard.employeeId,
    status: 'started',
    client_status: 'started',
    status_updated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', requestId).is('promoted_task_id', null).select('id')
  if (upErr) return { ok: false, error: upErr.message }
  // Someone else promoted it between the read above and this write.
  if (!promoted?.length) return { ok: false, error: 'This request was already promoted.' }

  // Carry the request's planned assignee onto the new task (plain assignment —
  // contribution scoring still happens in the task's Contributions tab).
  if (req.assigned_employee_id) {
    try {
      await admin.from('task_assignments')
        .insert({ task_id: taskId, employee_id: req.assigned_employee_id })
    } catch { /* best-effort */ }
  }

  // Internal promotion record + requester-visible Started milestone.
  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'promoted', visibility: 'internal',
    detail: { task_id: taskId, task_number: taskNumber },
  })
  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'status_changed',
    visibility: req.source === 'agency' ? 'agency' : 'client',
    detail: { from: req.status, to: 'started' },
  })
  after(() => notifyRequesterStatus(req as any, 'started'))

  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Board drag on a request that already has a task: move the TASK. The task
 * owns the status once it exists, so this runs the same follow-ups a status
 * change on the Tasks page runs (draft invoices, derived billing, analytics),
 * and the request follows through syncRequestStatusFromTask. The timeline
 * records that a manager moved it on the board, so it reads apart from the
 * designer's own changes.
 */
export async function moveRequestTaskOnBoard(
  requestId: string, to: BoardTaskStatus,
): Promise<ActionResult<{ requestStatus: RequestStatus | null }>> {
  if (!['in_progress', 'delivered', 'done', 'cancelled'].includes(to)) {
    return { ok: false, error: 'That move is not allowed from the board.' }
  }
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { data: req, error } = await admin.from('task_requests')
    .select('id, promoted_task:tasks!task_requests_promoted_task_id_fkey(id, task_number, status)')
    .eq('id', requestId).maybeSingle()
  if (error) return { ok: false, error: error.message }
  const linked = (req as { promoted_task?: { id: string; task_number: number | null; status: string } | null } | null)?.promoted_task
  const taskNumber = linked?.task_number
  if (taskNumber == null) return { ok: false, error: 'This request has no task yet. Refresh the page.' }

  // The task can already be there: a client asking for changes on a delivered
  // job moves the request back and leaves the task Delivered. Sending the card
  // to Under Review again is then a move of the request only, as in My Work;
  // it used to be refused with "It is already delivered."
  let from = to as string
  if (linked?.status === to) {
    await syncRequestStatusFromTask(linked.id, to)
  } else {
    const res = await setTaskStatus(admin as never, taskNumber, to, { actorId: guard.employeeId, via: 'Requests board' })
    if (!res.ok) return { ok: false, error: res.error }
    from = res.from
  }

  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'board_moved', visibility: 'internal',
    detail: { task_number: taskNumber, from, to },
  })
  revalidatePath(REVALIDATE)
  return { ok: true, data: { requestStatus: requestStatusFromTask(to) } }
}

/**
 * Assign (or clear) an employee on a request. Pre-promotion this is just a
 * planning marker — it does NOT create a task or task_assignment. When the
 * request is started (promoted), markRequestPromoted carries it onto the task.
 */
export async function assignRequestEmployee(
  requestId: string, employeeId: string | null, employeeName?: string | null,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('task_requests')
    .update({ assigned_employee_id: employeeId, updated_at: new Date().toISOString() })
    .eq('id', requestId)
  if (error) return { ok: false, error: error.message }
  await logRequestActivity(admin, {
    requestId, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: employeeId ? 'assigned' : 'unassigned', visibility: 'internal',
    detail: employeeId ? { employee_id: employeeId, employee_name: employeeName || null } : null,
  })
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Staff-created request (source = 'manual') — the "opportunity inbox" entry.
 * Lands in the New tab exactly like a client submission and, because the
 * portal scopes client links by client_id, it automatically appears on that
 * client's intake page ("Track My Requests") too. It only becomes a task
 * (and gets a task number) when someone presses Start.
 */
const OPEN_STATUSES = ['submitted', 'under_review', 'approved', 'started', 'in_progress', 'waiting_for_content', 'revision_requested']

/**
 * Brand onboarding moved to the template engine.
 *
 * `createBrandOnboardingChecklist` lived here and wrote nine hard-coded setup
 * steps for a client, skipping any it already had. That is now ONE built-in
 * template (`lib/templates/actions.ts`, `BUILT_IN_TEMPLATES`) run through
 * `runTemplate`, which keeps the same title-based skip rule and adds the
 * preview and the relative due dates every other repeatable job needed. The
 * step list itself is unchanged, still in `lib/requests/kind`.
 */

export async function createManualRequest(input: {
  clientId: string
  title: string
  description?: string
  designPlan?: string
  remarks?: string
  contentLink?: string
  referenceLink?: string
  extraLinks?: { label: string; url: string }[]
  isPlanned?: boolean
  serviceId?: string | null
  priority?: string
  dueDate?: string | null
  assignedEmployeeId?: string | null
  estimatedValue?: number | null
  /**
   * 'checklist' = complimentary or setup work: assigned and tracked, but never
   * a task, never billed, and never shown to the client. Defaults to a normal
   * request, so every existing caller is unaffected.
   */
  kind?: RequestKind
  /**
   * The shared Content Brief (src/lib/content-brief.ts) — written by the
   * Requests form and by a Social Calendar push. When present, the request is
   * a "brief" request: content_brief holds it exactly, and `description` gets
   * its plain-text projection for text-only readers (Tasks prefill, portal).
   * A caller may still pass `description` to prepend context (the calendar's
   * "Planned post for …" header) — it is used as-is when given.
   */
  contentBrief?: Partial<ContentBriefDraft> | ContentBrief | null
}): Promise<ActionResult<any>> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  // Same normalisation as a task title — a request usually becomes one.
  const title = normalizeTaskTitle(input.title)
  if (!title) return { ok: false, error: 'Title is required.' }
  if (!input.clientId) return { ok: false, error: 'Pick a client — the request shows on their intake portal.' }

  const admin = createAdminClient()
  const now = new Date().toISOString()

  // Same rule as the intake form: join the END of the client's open queue.
  let nextRank: number | null = null
  try {
    const { count } = await admin.from('task_requests')
      .select('id', { count: 'exact', head: true })
      .eq('client_id', input.clientId)
      .in('status', OPEN_STATUSES)
    nextRank = (count ?? 0) + 1
  } catch { /* defensive */ }

  const isChecklist = input.kind === REQUEST_KIND_CHECKLIST
  // The Requests form asks only for the Service; the brief's content type is
  // read off it (team mapping, then the service name). Only for callers that
  // send a brief — a capture/legacy request must not turn into a brief that
  // holds nothing but a type and hides its own description.
  let briefInput = input.contentBrief
  if (briefInput && !briefInput.contentType && input.serviceId) {
    try {
      const [{ data: svcs }, settings] = await Promise.all([
        admin.from('services').select('id, name'),
        getCompanySettings(),
      ])
      let serviceMap: Record<string, string> = {}
      try { serviceMap = JSON.parse(settings['social_content_type_services'] || '{}') } catch { /* malformed map */ }
      const derived = suggestContentType(input.serviceId, (svcs || []) as { id: string; name: string }[], serviceMap)
      if (derived) briefInput = { ...briefInput, contentType: derived }
    } catch { /* never block a request on this */ }
  }
  const brief = normalizeContentBrief(briefInput)
  const payload: Record<string, unknown> = {
    source: 'manual',
    kind: input.kind || REQUEST_KIND_REQUEST,
    client_id: input.clientId,
    title,
    description: (input.description || '').trim() || (brief ? contentBriefToText(brief) : '') || null,
    design_plan: (input.designPlan || '').trim() || null,
    remarks: (input.remarks || '').trim() || null,
    content_link: (input.contentLink || '').trim() || null,
    reference_link: (input.referenceLink || '').trim() || null,
    // A brief's links are mirrored here too, so older readers still list them.
    extra_links: brief ? brief.links : (input.extraLinks || []).filter(l => l.url?.trim()).slice(0, 10),
    ...(brief ? { content_brief: brief } : {}),
    is_planned: !!input.isPlanned,
    service_id: input.serviceId || null,
    priority: ['low', 'normal', 'high', 'urgent'].includes(input.priority || '') ? input.priority : 'normal',
    priority_rank: nextRank,
    due_date: input.dueDate || null,
    assigned_employee_id: input.assignedEmployeeId || null,
    status: 'submitted',
    client_status: 'submitted',
    // Staff created it — don't let it flag itself as "new external activity".
    last_staff_viewed_at: now,
    // Who planned it — the planner's half of a contribution suggestion.
    created_by: guard.employeeId,
  }
  if (input.estimatedValue != null && !isNaN(input.estimatedValue)) payload.estimated_value = input.estimatedValue
  const SELECT_COLS = '*, client:clients(id, name, code), agency:agencies(id, name), service:services(id, name), assigned_employee:employees!task_requests_assigned_employee_id_fkey(id, name:cqid), promoted_task:tasks!task_requests_promoted_task_id_fkey(id, task_number, title, status)'
  let { data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single()
  // Graceful pre-patch fallbacks: columns from later migrations may be missing.
  if (error && /created_by/i.test(error.message || '')) {
    delete payload.created_by   // pre-20261004100000: the request still saves
    ;({ data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single())
  }
  if (error && /priority_rank/i.test(error.message || '')) {
    delete payload.priority_rank
    ;({ data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single())
  }
  // Pre-migration (20261003120000): no content_brief column. The plain-text
  // description already carries the whole brief, so nothing is lost to a
  // reader — only the formatting and thumbnails.
  if (error && /content_brief/i.test(error.message || '')) {
    delete payload.content_brief
    ;({ data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single())
  }
  if (error && /estimated_value/i.test(error.message || '')) {
    delete payload.estimated_value
    ;({ data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single())
  }
  // Pre-migration (20260829180000): no kind column. A plain request is exactly
  // what it becomes without it, so only a checklist item is worth refusing.
  if (error && /\bkind\b/i.test(error.message || '')) {
    if (isChecklist) {
      return { ok: false, error: 'Complimentary items need migration 20260829180000. Apply it, then try again.' }
    }
    delete payload.kind
    ;({ data, error } = await admin.from('task_requests').insert(payload).select(SELECT_COLS).single())
  }
  if (error || !data) return { ok: false, error: error?.message || 'Could not create the request.' }

  // Client-visible "submitted" entry so it reads naturally on their portal
  // timeline — but a checklist item is ours, not theirs: the entry is logged
  // for staff only, or the client's timeline would announce work they are not
  // being told about and cannot see.
  await logRequestActivity(admin, {
    requestId: data.id, actorType: 'admin', actorId: guard.employeeId, actorLabel: 'Cirqle',
    action: 'submitted', visibility: isChecklist ? 'internal' : 'client', detail: { title },
  })

  revalidatePath(REVALIDATE)
  // Same rule as the page: the value is for people who can see billing amounts.
  const me = await loadCurrentUser()
  const canSeeValue = !me || me.isAdmin || financialVisibility(me).billingAmounts
  if (!canSeeValue) {
    const { estimated_value: _ev, ...safe } = data as Record<string, unknown>
    void _ev
    return { ok: true, data: safe as typeof data }
  }
  return { ok: true, data }
}

/**
 * Search tasks to link to a request (tasks already created on the Tasks page).
 * Excludes deleted tasks and tasks already linked to another request.
 * "#42" → exact task-number; otherwise title match (and number prefix).
 */
export async function searchTasksForLink(
  q: string, clientId?: string | null,
): Promise<ActionResult<any[]>> {
  const guard = await requireReadPermission(PERMS.REQUESTS_START)
  if (!guard.ok) return { ok: false, error: guard.error }
  const query = (q || '').trim()
  if (!query) return { ok: true, data: [] }

  const admin = createAdminClient()
  let builder = admin.from('tasks')
    .select('id, task_number, title, status, task_date, client:clients(id, name)')
    .is('deleted_at', null)
    .order('task_date', { ascending: false })
    .limit(25)
  if (clientId) builder = builder.eq('client_id', clientId)
  const num = query.startsWith('#') ? parseInt(query.slice(1), 10) : (/^\d+$/.test(query) ? parseInt(query, 10) : NaN)
  if (!isNaN(num)) builder = builder.eq('task_number', num)
  else builder = builder.ilike('title', `%${query}%`)

  const [{ data: tasks, error }, linked] = await Promise.all([
    builder,
    admin.from('task_requests').select('promoted_task_id').not('promoted_task_id', 'is', null),
  ])
  if (error) return { ok: false, error: error.message }
  const linkedIds = new Set((linked.data || []).map((r: any) => r.promoted_task_id))
  return { ok: true, data: (tasks || []).filter((t: any) => !linkedIds.has(t.id)).slice(0, 10) }
}

/**
 * Link an EXISTING task to a request (work already started on the Tasks page
 * before the request was promoted). Same semantics as Start — sets started,
 * logs + emails — then mirrors the task's current status onto the request
 * (e.g. linking an already-done task lands the request on Completed).
 */
export async function linkRequestToTask(
  requestId: string, taskId: string,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_START)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data: task, error } = await admin.from('tasks')
    .select('id, task_number, status, deleted_at')
    .eq('id', taskId).maybeSingle()
  if (error || !task || task.deleted_at) return { ok: false, error: 'Task not found.' }
  const { data: taken } = await admin.from('task_requests')
    .select('id, ref_no').eq('promoted_task_id', taskId).maybeSingle()
  if (taken && taken.id !== requestId) {
    return { ok: false, error: `That task is already linked to ${`REQ-${String(taken.ref_no ?? 0).padStart(4, '0')}`}.` }
  }

  const res = await markRequestPromoted(requestId, taskId, task.task_number ?? null)
  if (!res.ok) return res

  // Mirror the task's current status (it may already be past "started").
  const mirrored = requestStatusFromTask(task.status)
  if (mirrored && mirrored !== 'started') {
    await setRequestStatus(admin, requestId, mirrored, { type: 'admin', id: guard.employeeId, label: 'Cirqle' })
  }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Request brief for a promoted task — readable by ANY signed-in employee so
 * designers can open the client's design plan / links straight from the task
 * card. Returns staff-safe fields only (internal_notes stay manager-side).
 */
export async function getRequestBriefForTask(taskId: string): Promise<ActionResult<any>> {
  const employeeId = await resolveCurrentEmployeeId()
  if (!employeeId) return { ok: false, error: 'Not signed in.' }
  const admin = createAdminClient()
  try {
    const base = 'id, ref_no, title, description, design_plan, remarks, priority, due_date, status, source, created_at, ' +
      'content_link, reference_link, deliverables_link, drive_folder_link, extra_links, ' +
      'client:clients(id, name, code), agency:agencies(id, name), service:services(id, name), ' +
      'assigned_employee:employees!task_requests_assigned_employee_id_fkey(id, name:cqid)'
    // content_brief / social_meta come from later migrations — retry without.
    let res = await admin.from('task_requests').select(`${base}, content_brief, social_meta`)
      .eq('promoted_task_id', taskId).maybeSingle()
    if (res.error) res = await admin.from('task_requests').select(base).eq('promoted_task_id', taskId).maybeSingle() as any
    const data = res.data
    if (!data) return { ok: false, error: 'No request linked to this task.' }
    return { ok: true, data }
  } catch { return { ok: false, error: 'Request portal not set up.' } }
}

/** Close a revision item. */
export async function markRevisionAddressed(revisionId: string): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  const admin = createAdminClient()
  const { error } = await admin.from('request_revisions')
    .update({ status: 'addressed', resolved_at: new Date().toISOString() })
    .eq('id', revisionId)
  if (error) return { ok: false, error: error.message }
  revalidatePath(REVALIDATE)
  return { ok: true }
}

/**
 * Staff priority reorder — updates priority_rank for each request in the
 * supplied ordered array. Called from the drag-and-drop list on the Requests
 * page (and manual rank override). Rank 1 = highest priority.
 */
export async function reorderStaffPriority(requestIds: string[]): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!requestIds.length) return { ok: true }
  const admin = createAdminClient()
  const now = new Date().toISOString()
  const results = await Promise.all(
    requestIds.map((id, i) =>
      admin.from('task_requests')
        .update({ priority_rank: i + 1, updated_at: now })
        .eq('id', id)
    )
  )
  revalidatePath(REVALIDATE)
  // The list already shows the new order. When part of it did not save, the
  // stored order is a mix of old and new places, so say so.
  const failed = results.filter(r => r.error)
  if (failed.length) {
    return {
      ok: false,
      error: `The new order was not saved for ${failed.length} of ${requestIds.length} requests (${failed[0].error?.message ?? 'unknown error'}). Reload the page to see the saved order.`,
    }
  }
  return { ok: true }
}

// ─── Delete for good ─────────────────────────────────────────────────────────

export interface DeleteRequestsResult {
  deleted: string[]
  /** The ones that stayed, each with why. */
  kept: { id: string; label: string; reason: string }[]
  /** Set when the delete worked but its follow-up did not. */
  warning?: string
}

/** True for "this table does not exist": a module whose migration never ran. */
const tableNotThere = (e: { code?: string }) => e.code === '42P01' || e.code === 'PGRST205'

/**
 * Delete requests permanently — for clearing out test entries and cancelled
 * work. Admin only: unlike Archive this cannot be undone, and each request's
 * timeline and revisions go with it.
 *
 * Every id is checked here (requestDeleteBlocker, plus an advertising link);
 * the ones that must stay come back with the reason. A social calendar entry
 * that was sent as one of these is marked cancelled — the database would only
 * unlink it, and it would come back as work that was never sent.
 */
export async function deleteRequests(requestIds: string[]): Promise<ActionResult<DeleteRequestsResult>> {
  // The write guard first: it keeps a "view as" preview read-only, even when
  // the person being previewed is an admin. Then admins only.
  const guard = await requirePermission(PERMS.REQUESTS_MANAGE)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!guard.isAdmin) return { ok: false, error: 'Only an admin can delete requests.' }
  const ids = [...new Set(requestIds)].filter(Boolean)
  if (!ids.length) return { ok: false, error: 'No requests selected.' }
  if (ids.length > DELETE_LIMIT) return { ok: false, error: `Delete up to ${DELETE_LIMIT} at a time.` }

  const admin = createAdminClient()
  const { data: rows, error } = await admin.from('task_requests')
    .select('id, ref_no, title, status, promoted_task_id, promoted_task:tasks!task_requests_promoted_task_id_fkey(status, deleted_at)')
    .in('id', ids)
  if (error) return { ok: false, error: error.message }

  // Both links are read BEFORE deleting, because deleting clears them. A read
  // that fails for any reason but a missing table stops the whole delete.
  const ads = await admin.from('ad_projects').select('request_id').in('request_id', ids)
  if (ads.error && !tableNotThere(ads.error)) return { ok: false, error: ads.error.message }
  const plan = await admin.from('social_calendar_items').select('id, request_id').in('request_id', ids)
  if (plan.error && !tableNotThere(plan.error)) return { ok: false, error: plan.error.message }
  const advertised = new Set((ads.data ?? []).map(a => a.request_id as string))

  const result: DeleteRequestsResult = { deleted: [], kept: [] }
  for (const row of rows ?? []) {
    const task = Array.isArray(row.promoted_task) ? row.promoted_task[0] : row.promoted_task
    const keep = (reason: string) => result.kept.push({
      id: row.id, reason,
      label: row.ref_no ? `REQ-${String(row.ref_no).padStart(4, '0')}` : row.title,
    })
    const blocker = requestDeleteBlocker({ status: row.status, task })
      ?? (advertised.has(row.id) ? 'an advertising project is linked to it' : null)
    if (blocker) { keep(blocker); continue }

    // A discussion shared with the task or post this request became stays
    // with them; the request's own link cascades on delete.
    if (!(await detachSharedThreads(admin, 'request_id', [row.id]))) { keep('its discussion could not be kept'); continue }

    // Delete only the row that was checked: if its status changed or a task
    // was started since the read, this matches nothing.
    const asChecked = admin.from('task_requests').delete().eq('id', row.id).eq('status', row.status)
    const { data: gone, error: failed } = await (row.promoted_task_id
      ? asChecked.eq('promoted_task_id', row.promoted_task_id)
      : asChecked.is('promoted_task_id', null)
    ).select('id')
    if (failed) { keep(failed.message); continue }
    if (!gone?.length) { keep('it changed while you were deleting (reload and check it)'); continue }

    result.deleted.push(row.id)
    // The request's own timeline is deleted with it, so the record goes here.
    await logActivity({
      actorId: guard.employeeId, entityType: 'request', entityId: row.id, action: 'deleted',
      detail: { ref_no: row.ref_no, title: row.title, status: row.status, permanent: true },
    })
  }

  const entries = (plan.data ?? [])
    .filter(p => result.deleted.includes(p.request_id as string))
    .map(p => p.id as string)
  if (entries.length) {
    const { error: planFailed } = await admin.from('social_calendar_items')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .in('id', entries)
    if (planFailed) {
      result.warning = 'The social calendar entry behind it could not be marked cancelled. Remove it from the calendar.'
    }
  }

  if (result.deleted.length) {
    revalidatePath(REVALIDATE)
    revalidatePath('/dashboard/my-work')
    revalidatePath('/dashboard/social-calendar')
  }
  return { ok: true, data: result }
}
