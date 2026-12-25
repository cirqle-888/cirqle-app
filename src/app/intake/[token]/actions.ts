'use server'

/**
 * PUBLIC intake actions — no auth. Every action takes the share-link token and
 * resolves/scopes it server-side. These actions can ONLY:
 *   (a) insert a task_requests row for the token's client/agency,
 *   (b) update external fields of the token's OWN requests,
 *   (c) read external-safe fields + external-visible timeline of own requests.
 * No internal data (notes, assignments, pricing, other tenants) is ever selected.
 */

import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logRequestActivity, bumpExternalActivity, type Visibility } from '@/lib/requests/core'
import { notifyNewRequest } from '@/lib/requests/notify'
import { columnExists } from '@/lib/supabase/server'
import { REQUEST_KIND_CHECKLIST } from '@/lib/requests/kind'
import { normalizeTaskTitle } from '@/lib/utils/title-case'
import { REPEAT_WINDOW_MS, TYPED_FIELDS, isSameSubmission } from '@/lib/requests/repeat-submit'
import { EXTERNAL_REQUEST_COLS } from '@/lib/requests/external-cols'

interface ActionResult<T = void> { ok: boolean; error?: string; data?: T }

/** Statuses the requester can still reorder (open work). */
const OPEN_STATUSES = ['submitted', 'under_review', 'approved', 'started', 'in_progress', 'waiting_for_content', 'revision_requested']

// ─── Token resolution ─────────────────────────────────────────────────────────

interface ResolvedLink {
  linkId: string
  type: 'client' | 'agency' | 'generic'
  clientId: string | null
  agencyId: string | null
  requesterLabel: string
  visibility: Visibility
}

async function resolveToken(token: string): Promise<ResolvedLink | null> {
  if (!token || token.length < 16) return null
  try {
    const admin = createAdminClient()
    const { data: link } = await admin
      .from('intake_links')
      .select('id, type, client_id, agency_id, is_active, expires_at, client:clients(name), agency:agencies(name)')
      .eq('token', token)
      .maybeSingle()
    if (!link || !link.is_active) return null
    if (link.expires_at && new Date(link.expires_at) < new Date()) return null

    void admin.from('intake_links').update({ last_used_at: new Date().toISOString() }).eq('id', link.id).then(undefined, () => {})

    const clientName = (link as any).client?.name as string | undefined
    const agencyName = (link as any).agency?.name as string | undefined
    return {
      linkId: link.id,
      type: link.type,
      clientId: link.client_id,
      agencyId: link.agency_id,
      requesterLabel: clientName || agencyName || 'Guest',
      visibility: link.type === 'agency' ? 'agency' : 'client',
    }
  } catch { return null }
}

/**
 * What this link's holder may see: a request belongs to the token when the
 * tenant ids match (or, on a generic link, when it came through this link).
 *
 * Two filters, and the second matters as much as the first: CHECKLIST items are
 * ours — complimentary work and brand setup — and must never appear on a
 * client's portal, count toward their quota, or be reorderable by them. Every
 * client-facing read of task_requests goes through here, which is the only
 * reason that guarantee is checkable in one place.
 *
 * `kind` needs migration 20260829180000. Before it lands there are no checklist
 * items to hide, so the filter is left off rather than failing the read.
 *
 * Answers with a function to put on a query, and never with the query. A query
 * is "thenable": handed back from an async function it runs at once, and the
 * caller gets the finished answer, which has no `.eq()` or `.order()`. That is
 * how every action in this file except sending a request came to throw from
 * the day the `kind` check made this helper async.
 */
async function ownershipScope(link: ResolvedLink): Promise<<Q>(query: Q) => Q> {
  const hasKind = await columnExists(createAdminClient(), 'task_requests', 'kind')
  return <Q>(query: Q): Q => {
    const q = query as any
    const scoped =
      link.type === 'client' ? q.eq('client_id', link.clientId)
      : link.type === 'agency' ? q.eq('agency_id', link.agencyId)
      : q.eq('link_id', link.linkId)
    return hasKind ? scoped.neq('kind', REQUEST_KIND_CHECKLIST) : scoped
  }
}

/** `REQ-0042`, as the requester sees it. */
function refLabel(refNo: unknown): string {
  return `REQ-${String(refNo).padStart(4, '0')}`
}

/**
 * The request this link filed a moment ago, when it is the very one being sent
 * again (see repeat-submit.ts). Only a request nobody has touched yet counts:
 * one the requester has cancelled since is not what they are sending now.
 * A failed look answers "none", so the request is filed as it always was.
 */
async function justFiled(
  admin: ReturnType<typeof createAdminClient>, link: ResolvedLink, sending: Record<string, unknown>,
): Promise<{ ref_no: unknown; track_token: string } | null> {
  try {
    const { data } = await admin.from('task_requests')
      .select(`ref_no, track_token, extra_links, ${TYPED_FIELDS.join(', ')}`)
      .eq('link_id', link.linkId)
      .eq('title', sending.title as string)
      .eq('status', 'submitted')
      .gte('created_at', new Date(Date.now() - REPEAT_WINDOW_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(5)
    const rows = (data || []) as unknown as Record<string, unknown>[]
    const same = rows.find(r => isSameSubmission(r, sending))
    return same ? { ref_no: same.ref_no, track_token: String(same.track_token ?? '') } : null
  } catch { return null }
}

// ─── Submit ───────────────────────────────────────────────────────────────────

export interface IntakeSubmitInput {
  title: string
  description?: string
  remarks?: string
  design_plan?: string
  priority?: 'low' | 'normal' | 'high' | 'urgent'
  due_date?: string | null
  is_planned?: boolean
  content_link?: string
  reference_link?: string
  extra_links?: { label: string; url: string }[]
  service_id?: string | null
  submitter_name?: string
  submitter_email?: string
  submitter_phone?: string
  /** Honeypot — must stay empty. Bots fill it; humans never see it. */
  website?: string
}

export async function submitIntakeRequest(
  token: string,
  input: IntakeSubmitInput,
): Promise<ActionResult<{ ref: string; trackToken: string }>> {
  if (input.website) return { ok: true, data: { ref: 'REQ-0000', trackToken: '' } } // silently drop bots
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }

  // Client-typed titles get the same professional formatting as staff ones.
  const title = normalizeTaskTitle(input.title)
  if (!title) return { ok: false, error: 'Title is required.' }
  if (title.length > 300) return { ok: false, error: 'Title is too long.' }

  const admin = createAdminClient()

  // New requests join the END of the requester's priority queue (rank = open+1).
  let nextRank: number | null = null
  try {
    const scope = await ownershipScope(link)
    const { count, error: countErr } = await scope(admin.from('task_requests').select('id', { count: 'exact', head: true }))
      .in('status', OPEN_STATUSES)
    // A failed count must not put the request first in the queue.
    if (!countErr && count != null) nextRank = count + 1
  } catch { /* defensive */ }

  const payload: Record<string, unknown> = {
    link_id: link.linkId,
    source: link.type,
    client_id: link.clientId,
    agency_id: link.agencyId,
    submitter_name: input.submitter_name?.trim() || null,
    submitter_email: input.submitter_email?.trim() || null,
    submitter_phone: input.submitter_phone?.trim() || null,
    title,
    description: input.description?.trim() || null,
    remarks: input.remarks?.trim() || null,
    design_plan: input.design_plan?.trim() || null,
    priority: input.priority || 'normal',
    priority_rank: nextRank,
    due_date: input.due_date || null,
    is_planned: !!input.is_planned,
    content_link: input.content_link?.trim() || null,
    reference_link: input.reference_link?.trim() || null,
    extra_links: (input.extra_links || []).filter(l => l.url?.trim()).slice(0, 10),
    service_id: input.service_id || null,
  }
  // Sent twice (the answer to the first Send was lost on a weak signal)?
  // Answer with the request that is already filed: no second card, no second email.
  const repeat = await justFiled(admin, link, payload)
  if (repeat) return { ok: true, data: { ref: refLabel(repeat.ref_no), trackToken: repeat.track_token } }

  let { data, error } = await admin.from('task_requests').insert(payload)
    .select('id, ref_no, track_token, title, source').single()
  // Graceful pre-patch fallback: priority_rank column missing → retry without it.
  if (error && /priority_rank/i.test(error.message || '')) {
    delete payload.priority_rank
    ;({ data, error } = await admin.from('task_requests').insert(payload)
      .select('id, ref_no, track_token, title, source').single())
  }
  if (error || !data) return { ok: false, error: 'Could not submit the request. Please try again.' }

  const actorLabel = input.submitter_name?.trim() || link.requesterLabel
  await logRequestActivity(admin, {
    requestId: data.id,
    actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel,
    action: 'submitted',
    visibility: link.visibility,
    detail: { title },
  })

  after(() => notifyNewRequest(data as any, actorLabel))

  return { ok: true, data: { ref: refLabel(data.ref_no), trackToken: data.track_token } }
}

// ─── Track list + timeline ────────────────────────────────────────────────────

export async function getMyRequests(token: string): Promise<ActionResult<{ rows: any[] }>> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const admin = createAdminClient()
  const scope = await ownershipScope(link)
  const { data, error } = await scope(admin.from('task_requests').select(EXTERNAL_REQUEST_COLS))
    .order('created_at', { ascending: false }).limit(100)
  if (error) return { ok: false, error: 'Could not load requests.' }
  return { ok: true, data: { rows: data || [] } }
}

export async function getExternalTimeline(token: string, requestId: string): Promise<ActionResult<{ rows: any[] }>> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const admin = createAdminClient()

  // Ownership check first — never leak another tenant's timeline.
  const scope = await ownershipScope(link)
  const { data: own } = await scope(admin.from('task_requests').select('id'))
    .eq('id', requestId).maybeSingle()
  if (!own) return { ok: false, error: 'Not found.' }

  const { data, error } = await admin
    .from('request_activity')
    .select('id, actor_type, actor_label, action, detail, created_at')
    .eq('request_id', requestId)
    .eq('visibility', link.visibility)
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) return { ok: false, error: 'Could not load activity.' }
  return { ok: true, data: { rows: data || [] } }
}

// ─── External edits (each one logs activity + bumps the indicator) ────────────

async function ownRequest(link: ResolvedLink, requestId: string) {
  const admin = createAdminClient()
  const scope = await ownershipScope(link)
  const { data } = await scope(admin.from('task_requests').select('id, status'))
    .eq('id', requestId).maybeSingle()
  return data ? { admin, request: data } : null
}

export async function addRequestLink(
  token: string, requestId: string, label: string, url: string,
): Promise<ActionResult> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const u = (url || '').trim()
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: 'Enter a valid link (https://…).' }
  const own = await ownRequest(link, requestId)
  if (!own) return { ok: false, error: 'Not found.' }

  const { data: cur } = await own.admin.from('task_requests').select('extra_links').eq('id', requestId).single()
  const links = Array.isArray(cur?.extra_links) ? cur!.extra_links : []
  if (links.length >= 20) return { ok: false, error: 'Link limit reached.' }
  const { error } = await own.admin.from('task_requests')
    .update({ extra_links: [...links, { label: (label || 'Link').trim().slice(0, 80), url: u }] })
    .eq('id', requestId)
  if (error) return { ok: false, error: 'Could not add the link.' }

  await logRequestActivity(own.admin, {
    requestId, actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel: link.requesterLabel, action: 'link_added',
    visibility: link.visibility, detail: { label: label || 'Link', url: u },
  })
  await bumpExternalActivity(own.admin, requestId)
  return { ok: true }
}

export async function updateRequestRemarks(
  token: string, requestId: string, remarks: string,
): Promise<ActionResult> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const own = await ownRequest(link, requestId)
  if (!own) return { ok: false, error: 'Not found.' }

  const { data: cur } = await own.admin.from('task_requests').select('remarks').eq('id', requestId).single()
  const next = (remarks || '').trim().slice(0, 2000)
  const { error } = await own.admin.from('task_requests').update({ remarks: next || null }).eq('id', requestId)
  if (error) return { ok: false, error: 'Could not update remarks.' }

  await logRequestActivity(own.admin, {
    requestId, actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel: link.requesterLabel, action: 'field_changed',
    visibility: link.visibility, detail: { field: 'remarks', from: cur?.remarks ?? null, to: next || null },
  })
  await bumpExternalActivity(own.admin, requestId)
  return { ok: true }
}

/**
 * Reorder the requester's OPEN requests (priority ranking 1..N — design v1.1).
 * `orderedIds` is the full open list, most-important first. Every id must
 * belong to this token's tenant — others are silently ignored.
 */
export async function reorderMyRequests(
  token: string, orderedIds: string[],
): Promise<ActionResult> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) return { ok: true }

  const admin = createAdminClient()
  // Ownership: fetch this tenant's open request ids, keep only those.
  const scope = await ownershipScope(link)
  const { data: own, error: ownErr } = await scope(admin.from('task_requests').select('id'))
    .in('status', OPEN_STATUSES)
  if (ownErr) return { ok: false, error: 'Could not save the new order. Please try again.' }
  const ownIds = new Set((own || []).map((r: any) => r.id))
  const ranked = orderedIds.filter(id => ownIds.has(id))

  let rank = 1
  let notSaved = false
  for (const id of ranked) {
    const { error } = await admin.from('task_requests').update({ priority_rank: rank }).eq('id', id)
    if (error) notSaved = true
    rank++
  }
  // The page shows the new order before this answers, so it has to hear when it did not hold.
  if (notSaved) return { ok: false, error: 'Could not save the new order. Please try again.' }
  if (ranked.length > 0) {
    await logRequestActivity(admin, {
      requestId: ranked[0],
      actorType: link.type === 'agency' ? 'agency' : 'client',
      actorLabel: link.requesterLabel,
      action: 'field_changed',
      visibility: link.visibility,
      detail: { field: 'priority order', to: `${ranked.length} request(s) reordered` },
    })
    await bumpExternalActivity(admin, ranked[0])
  }
  return { ok: true }
}

export async function submitRevisionRequest(
  token: string, requestId: string, note: string, link_url?: string,
): Promise<ActionResult> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const n = (note || '').trim()
  if (!n) return { ok: false, error: 'Describe the revision you need.' }
  const own = await ownRequest(link, requestId)
  if (!own) return { ok: false, error: 'Not found.' }

  // Both writes were unchecked: a failed one still answered "sent".
  const notSent = 'Could not send your revision request. Please try again.'
  const { data: revision, error: revisionErr } = await own.admin.from('request_revisions').insert({
    request_id: requestId,
    requested_by_type: link.type === 'agency' ? 'agency' : 'client',
    note: n.slice(0, 2000),
    link: link_url?.trim() || null,
  }).select('id').single()
  if (revisionErr || !revision) return { ok: false, error: notSent }

  // Revision flips the request into revision_requested (external-facing state).
  const { error: statusErr } = await own.admin.from('task_requests').update({
    status: 'revision_requested', client_status: 'revision_requested',
    status_updated_at: new Date().toISOString(),
  }).eq('id', requestId)
  if (statusErr) {
    // The team works from the status, so a note without it is one nobody sees.
    // Take the note back: the next try must not leave two revisions for one ask.
    await own.admin.from('request_revisions').delete().eq('id', revision.id)
    return { ok: false, error: notSent }
  }

  await logRequestActivity(own.admin, {
    requestId, actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel: link.requesterLabel, action: 'revision_requested',
    visibility: link.visibility, detail: { message: n.slice(0, 300) },
  })
  await bumpExternalActivity(own.admin, requestId)
  return { ok: true }
}

// ─── Edit request sections (each change is logged to the timeline) ────────────

/** Fields the requester may edit on their own request. */
const EDITABLE_FIELDS = ['title', 'description', 'design_plan', 'due_date'] as const
export type EditableField = typeof EDITABLE_FIELDS[number]

export async function updateRequestField(
  token: string, requestId: string, field: EditableField, value: string,
): Promise<ActionResult> {
  if (!EDITABLE_FIELDS.includes(field)) return { ok: false, error: 'This field cannot be edited.' }
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const own = await ownRequest(link, requestId)
  if (!own) return { ok: false, error: 'Not found.' }

  const next = (value || '').trim().slice(0, field === 'title' ? 300 : 5000) || null
  if (field === 'title' && !next) return { ok: false, error: 'Title cannot be empty.' }
  if (field === 'due_date' && next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) {
    return { ok: false, error: 'Pick a valid date.' }
  }

  const { data: cur } = await own.admin.from('task_requests').select(field).eq('id', requestId).single()
  const { error } = await own.admin.from('task_requests')
    .update({ [field]: next, updated_at: new Date().toISOString() })
    .eq('id', requestId)
  if (error) return { ok: false, error: 'Could not save the change.' }

  const truncate = (v: unknown) => typeof v === 'string' ? v.slice(0, 200) : v
  await logRequestActivity(own.admin, {
    requestId, actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel: link.requesterLabel, action: 'field_changed',
    visibility: link.visibility,
    detail: { field, from: truncate((cur as any)?.[field] ?? null), to: truncate(next) },
  })
  await bumpExternalActivity(own.admin, requestId)
  return { ok: true }
}

// ─── Cancel (only before work starts) ──────────────────────────────────────────

const CANCELLABLE = ['submitted', 'under_review', 'approved', 'waiting_for_content', 'revision_requested']

export async function cancelMyRequest(token: string, requestId: string): Promise<ActionResult> {
  const link = await resolveToken(token)
  if (!link) return { ok: false, error: 'This link is no longer valid.' }
  const own = await ownRequest(link, requestId)
  if (!own) return { ok: false, error: 'Not found.' }
  if (!CANCELLABLE.includes(own.request.status)) {
    return { ok: false, error: 'Work has already started on this request — please contact Cirqle to cancel.' }
  }

  const { error } = await own.admin.from('task_requests').update({
    status: 'cancelled', client_status: 'cancelled', priority_rank: null,
    status_updated_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq('id', requestId)
  if (error) {
    // Pre-patch DB: 'cancelled' not yet in the status constraint.
    if (/check|constraint/i.test(error.message || '')) {
      return { ok: false, error: 'Cancellation needs the v1.1 update — ask Cirqle to apply it.' }
    }
    return { ok: false, error: 'Could not cancel the request.' }
  }

  await logRequestActivity(own.admin, {
    requestId, actorType: link.type === 'agency' ? 'agency' : 'client',
    actorLabel: link.requesterLabel, action: 'status_changed',
    visibility: link.visibility, detail: { from: own.request.status, to: 'cancelled' },
  })
  await bumpExternalActivity(own.admin, requestId)
  return { ok: true }
}
