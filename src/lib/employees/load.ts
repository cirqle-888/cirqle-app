import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import type { CurrentUser } from '@/lib/permissions/check'
import { loadServiceScope } from '@/lib/scope/service-scope'
import { visibleEmployeeIds } from '@/lib/scope/employee-scope'
import { shownAvatar } from '@/lib/avatars/rules'
import { todayISO } from '@/lib/utils/local-date'
import { resolveEmployeeStatus } from './status'
import { directoryCaps, subjectCaps, type DirectoryCaps, type SubjectCaps } from './viewer'
import type { AttentionItem, DirectoryRow } from './search'
import { historyLabel } from './history'
import { CORRECTION_FIELDS, type CorrectionField } from './corrections'

/**
 * Server-side loaders for People → Employees.
 *
 * Every read here runs on the service role, so every rule is applied here,
 * before anything is projected: the viewer is resolved first, the roster is
 * narrowed to the viewer's scope, and only the columns that viewer may see are
 * selected. Names are never read (scripts/check-name-privacy.mjs); the browser
 * shows a name only through the viewer's own visible-names mapping.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
type Admin = ReturnType<typeof createAdminClient>

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
const ORIGIN = () => process.env.NEXT_PUBLIC_SUPABASE_URL ?? null

/** Is a missing table/column the reason a read failed? Then the feature degrades instead of failing. */
function isMissing(error: { code?: string } | null | undefined): boolean {
  return !!error && ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')
}

async function colleagueScope(admin: Admin, user: CurrentUser, caps: DirectoryCaps): Promise<Set<string> | null> {
  if (caps.seesEveryone) return null
  const scope = await loadServiceScope(admin, user, 'global')
  return visibleEmployeeIds(admin, scope)
}

interface Catalog {
  categories: { id: string; name: string; isActive: boolean }[]
  services: { id: string; name: string; categoryId: string | null; isActive: boolean }[]
}

async function loadCatalog(admin: Admin): Promise<Catalog> {
  const [cats, svcs] = await Promise.all([
    admin.from('service_categories').select('id, name, is_active, display_order').order('display_order'),
    admin.from('services').select('id, name, category_id, is_active').order('name'),
  ])
  return {
    categories: ((cats.data ?? []) as Row[]).map(c => ({ id: c.id, name: c.name, isActive: c.is_active !== false })),
    services: ((svcs.data ?? []) as Row[]).map(s => ({ id: s.id, name: s.name, categoryId: s.category_id ?? null, isActive: s.is_active !== false })),
  }
}

// ── Directory ────────────────────────────────────────────────────────────────

export interface DirectoryData {
  rows: DirectoryRow[]
  caps: DirectoryCaps
  designations: { id: string; name: string }[]
  categories: { id: string; name: string }[]
  services: { id: string; name: string }[]
  /** Set when part of the page could not be read, so empty is never mistaken for "none". */
  partial: string[]
}

export async function loadDirectory(user: CurrentUser): Promise<DirectoryData> {
  const caps = directoryCaps(user)
  const admin = createAdminClient()
  const partial: string[] = []

  // Literal column lists (the name-privacy gate reads them); contact columns
  // are a separate read, made only for viewers allowed to see them.
  const [empRes, contactRes, visible, catalog, dsgRes, directRes, catRes, pendingRes] = await Promise.all([
    admin.from('employees')
      .select('id, cqid, avatar_url, is_active, is_archived, auth_id, invite_token, invite_token_expires_at, registered_at, designation:designation_id ( id, name, is_admin )')
      .order('cqid'),
    caps.canSeeContacts
      ? admin.from('employees').select('id, email, phone')
      : Promise.resolve({ data: [] as Row[], error: null }),
    colleagueScope(admin, user, caps),
    loadCatalog(admin),
    admin.from('designations').select('id, name, display_order').order('display_order'),
    admin.from('employee_services').select('employee_id, service_id'),
    admin.from('employee_service_categories').select('employee_id, category_id'),
    caps.canReview
      ? admin.from('profile_change_requests').select('employee_id').eq('status', 'pending')
      : Promise.resolve({ data: [] as Row[], error: null }),
  ])
  if (empRes.error) throw new Error('Could not load employees.')
  if (directRes.error || catRes.error) partial.push('assignments')
  if (pendingRes.error && !isMissing(pendingRes.error)) partial.push('corrections')

  const svcName = new Map(catalog.services.map(s => [s.id, s.name]))
  const catName = new Map(catalog.categories.map(c => [c.id, c.name]))
  const directBy = new Map<string, string[]>()
  for (const r of (directRes.data ?? []) as Row[]) (directBy.get(r.employee_id) ?? directBy.set(r.employee_id, []).get(r.employee_id)!).push(r.service_id)
  const catsBy = new Map<string, string[]>()
  for (const r of (catRes.data ?? []) as Row[]) (catsBy.get(r.employee_id) ?? catsBy.set(r.employee_id, []).get(r.employee_id)!).push(r.category_id)
  const pending = new Set(((pendingRes.data ?? []) as Row[]).map(r => r.employee_id as string))
  const contactBy = new Map(((contactRes.data ?? []) as Row[]).map(r => [r.id as string, r]))
  if (contactRes.error) partial.push('contact details')

  const now = new Date()
  const rows: DirectoryRow[] = []
  for (const e of (empRes.data ?? []) as unknown as Row[]) {
    if (visible && !visible.has(e.id)) continue          // scope BEFORE search, counts and paging
    const d = one(e.designation) as Row | null
    const st = resolveEmployeeStatus({
      is_active: e.is_active, is_archived: e.is_archived, has_account: !!e.auth_id,
      has_invite: !!e.invite_token, invite_expires_at: e.invite_token_expires_at, registered_at: e.registered_at,
    }, now)
    const categories = (catsBy.get(e.id) ?? []).map(id => ({ id, name: catName.get(id) ?? 'Unknown category' }))
    const services = (directBy.get(e.id) ?? []).map(id => ({ id, name: svcName.get(id) ?? 'Unknown service' }))
    const isAdminDesignation = d?.is_admin === true

    const attention: AttentionItem[] = []
    if (st.employment !== 'archived') {
      if ((caps.canInvite || caps.canArchive) && st.access === 'invite_expired') attention.push({ kind: 'invite_expired', label: 'Invitation expired' })
      if (caps.canEdit && !d) attention.push({ kind: 'no_designation', label: 'No designation' })
      if (caps.canEdit && st.employment === 'active' && !isAdminDesignation && !categories.length && !services.length) {
        attention.push({ kind: 'no_assignment', label: 'No department or service' })
      }
    }
    if ((caps.canInvite || caps.canArchive) && st.access === 'needs_attention') attention.push({ kind: 'state_conflict', label: st.warnings[0] ?? 'Account state is inconsistent' })
    if (pending.has(e.id)) attention.push({ kind: 'correction_pending', label: 'Correction requested' })

    rows.push({
      id: e.id,
      cqid: e.cqid,
      avatarUrl: shownAvatar(e.avatar_url, ORIGIN()),
      designation: d ? { id: d.id, name: d.name } : null,
      isAdminDesignation,
      categories, services,
      employment: st.employment,
      access: st.access,
      warnings: st.warnings,
      // The expiry is shown only to those who handle invitations.
      inviteExpiresAt: caps.canInvite && e.invite_token ? e.invite_token_expires_at ?? null : null,
      attention,
      ...(caps.canSeeContacts ? { contact: { email: contactBy.get(e.id)?.email ?? null, phone: contactBy.get(e.id)?.phone ?? null } } : {}),
    })
  }

  return {
    rows, caps,
    designations: ((dsgRes.data ?? []) as Row[]).map(d => ({ id: d.id, name: d.name })),
    categories: catalog.categories.filter(c => c.isActive).map(({ id, name }) => ({ id, name })),
    services: catalog.services.filter(s => s.isActive).map(({ id, name }) => ({ id, name })),
    partial,
  }
}

// ── Profile ──────────────────────────────────────────────────────────────────

export interface EffectiveService {
  id: string
  name: string
  direct: boolean
  /** Categories that include this service and are assigned to the person. */
  viaCategories: string[]
}

export interface OpenItem { kind: 'task' | 'request'; id: string; title: string; due: string | null; overdue: boolean; serviceId: string | null }

export interface CorrectionView {
  id: string
  status: 'pending' | 'approved' | 'rejected'
  submittedAt: string | null
  reviewedAt: string | null
  reviewerCqid: string | null
  reason: string | null
  note: string | null
  fields: { field: CorrectionField; from: string | null; to: string | null; current: string | null; stale: boolean }[]
}

export interface ProfileData {
  id: string
  cqid: string
  avatarUrl: string | null
  designation: { id: string; name: string } | null
  isAdminDesignation: boolean
  employment: ReturnType<typeof resolveEmployeeStatus>['employment']
  access: ReturnType<typeof resolveEmployeeStatus>['access']
  warnings: string[]
  inviteExpiresAt: string | null
  registeredAt: string | null
  joinedDate: string | null
  archivedAt: string | null
  /** For the two-editor conflict check. */
  updatedAt: string | null
  caps: SubjectCaps
  readOnly: boolean
  contact?: { email: string | null; phone: string | null; hasAccount: boolean }
  personal?: { dateOfBirth: string | null; emergencyName: string | null; emergencyPhone: string | null }
  assignments: { categories: { id: string; name: string }[]; direct: { id: string; name: string }[]; effective: EffectiveService[] }
  work?: { openTasks: number; openRequests: number; overdue: number; items: OpenItem[] }
  pay?: { salaryType: string | null; baseSalary: number | null; hourlyRate: number | null; revealSalary: boolean | null; salaryDay: number | null; salaryDaySupported: boolean }
  history?: { id: string; label: string; actorCqid: string | null; at: string }[]
  corrections?: CorrectionView[]
  /** An existing 1:1 chat between viewer and subject; never created by viewing. */
  dmConversationId: string | null
  options?: {
    designations?: { id: string; name: string; isAdmin: boolean }[]
    catalog?: Catalog
  }
  partial: string[]
}

export type ProfileResult =
  | { status: 'ok'; data: ProfileData }
  | { status: 'not_found' }
  | { status: 'forbidden' }

const OPEN_TASK = ['pending', 'in_progress']
const OPEN_REQUEST = ['submitted', 'in_progress']

export async function loadProfile(user: CurrentUser | null, id: string, opts: { light?: boolean } = {}): Promise<ProfileResult> {
  if (!user || !/^[0-9a-f-]{36}$/i.test(id)) return { status: user ? 'not_found' : 'forbidden' }
  const admin = createAdminClient()
  const dcaps = directoryCaps(user)

  // 1. Who is it, and may this viewer open it at all? Nothing private yet.
  const { data: head, error: headErr } = await admin.from('employees')
    .select('id, designation:designation_id ( is_admin )').eq('id', id).maybeSingle()
  if (headErr) throw new Error('Could not load this profile.')
  if (!head) return { status: 'not_found' }
  const isAdminDesignation = (one((head as Row).designation) as Row | null)?.is_admin === true
  const isSelf = user.employeeId === id
  let visible = true
  if (!isSelf && dcaps.canBrowse && !dcaps.seesEveryone) {
    const scoped = await colleagueScope(admin, user, dcaps)
    visible = !scoped || scoped.has(id)
  }
  const caps = subjectCaps(user, { id, isAdminDesignation }, visible)
  // Same answer for "not there" and "not yours": a private profile is not revealed by a link.
  if (!caps.canOpen) return { status: 'not_found' }

  const partial: string[] = []

  // 2. Only the columns this viewer may see: one read per permitted group.
  const none = Promise.resolve({ data: null as Row | null, error: null })
  const [baseRes, contactRes, personalRes, payRes] = await Promise.all([
    admin.from('employees')
      .select('id, cqid, avatar_url, is_active, is_archived, archived_at, auth_id, invite_token, invite_token_expires_at, registered_at, joined_date, updated_at, designation:designation_id ( id, name, is_admin )')
      .eq('id', id).maybeSingle(),
    caps.canSeeContacts ? admin.from('employees').select('email, phone').eq('id', id).maybeSingle() : none,
    caps.canSeePersonal ? admin.from('employees').select('date_of_birth, emergency_contact_name, emergency_contact_phone').eq('id', id).maybeSingle() : none,
    caps.canSeePay ? admin.from('employees').select('salary_type, base_salary, hourly_rate, reveal_salary').eq('id', id).maybeSingle() : none,
  ])
  if (baseRes.error || !baseRes.data) throw new Error('Could not load this profile.')
  if (contactRes.error || personalRes.error || payRes.error) partial.push('some details')
  const e = { ...(baseRes.data as Row), ...((contactRes.data ?? {}) as Row), ...((personalRes.data ?? {}) as Row), ...((payRes.data ?? {}) as Row) } as Row
  const d = one(e.designation) as Row | null
  const st = resolveEmployeeStatus({
    is_active: e.is_active, is_archived: e.is_archived, has_account: !!e.auth_id,
    has_invite: !!e.invite_token, invite_expires_at: e.invite_token_expires_at, registered_at: e.registered_at,
  })

  // Pay day: read only where the column exists (it is not on the live database yet).
  let salaryDay: number | null = null
  let salaryDaySupported = false
  if (caps.canSeePay) {
    const r = await admin.from('employees').select('salary_day').eq('id', id).maybeSingle()
    if (!r.error) { salaryDaySupported = true; salaryDay = (r.data as Row | null)?.salary_day ?? null }
  }

  const catalog = await loadCatalog(admin)
  const [directRes, catRes] = await Promise.all([
    admin.from('employee_services').select('service_id').eq('employee_id', id),
    admin.from('employee_service_categories').select('category_id').eq('employee_id', id),
  ])
  if (directRes.error || catRes.error) partial.push('assignments')
  const directIds = new Set(((directRes.data ?? []) as Row[]).map(r => r.service_id as string))
  const catIds = new Set(((catRes.data ?? []) as Row[]).map(r => r.category_id as string))
  const catName = new Map(catalog.categories.map(c => [c.id, c.name]))
  const effective: EffectiveService[] = []
  for (const s of catalog.services) {
    const via = s.categoryId && catIds.has(s.categoryId) ? [catName.get(s.categoryId) ?? 'a department'] : []
    if (directIds.has(s.id) || via.length) effective.push({ id: s.id, name: s.name, direct: directIds.has(s.id), viaCategories: via })
  }

  const light = !!opts.light
  const [work, history, corrections, dm, designations] = await Promise.all([
    caps.canSeeWork ? loadOpenWork(admin, id, light ? 3 : 8).catch(() => { partial.push('work'); return undefined }) : Promise.resolve(undefined),
    caps.canSeeHistory && !light ? loadHistory(admin, id).catch(() => { partial.push('history'); return undefined }) : Promise.resolve(undefined),
    (caps.isSelf || caps.canReview) && !light ? loadCorrections(admin, id, e, caps).catch(() => { partial.push('corrections'); return undefined }) : Promise.resolve(undefined),
    !isSelf && (user.isAdmin || user.permissions.has('chat.access')) ? findExistingDm(admin, user.employeeId, id).catch(() => null) : Promise.resolve(null),
    caps.canAssignDesignation && !light
      ? admin.from('designations').select('id, name, is_admin, display_order').order('display_order')
          .then(r => ((r.data ?? []) as Row[]).map(x => ({ id: x.id, name: x.name, isAdmin: x.is_admin === true })))
      : Promise.resolve(undefined),
  ])

  const data: ProfileData = {
    id: e.id,
    cqid: e.cqid,
    avatarUrl: shownAvatar(e.avatar_url, ORIGIN()),
    designation: d ? { id: d.id, name: d.name } : null,
    isAdminDesignation,
    employment: st.employment,
    access: st.access,
    warnings: caps.canInvite || caps.canArchive || isSelf ? st.warnings : [],
    inviteExpiresAt: (caps.canInvite || isSelf) && e.invite_token ? e.invite_token_expires_at ?? null : null,
    registeredAt: e.registered_at ?? null,
    joinedDate: e.joined_date ?? null,
    archivedAt: e.archived_at ?? null,
    updatedAt: e.updated_at ?? null,
    caps,
    readOnly: dcaps.readOnly,
    ...(caps.canSeeContacts ? { contact: { email: e.email ?? null, phone: e.phone ?? null, hasAccount: !!e.auth_id } } : {}),
    ...(caps.canSeePersonal ? { personal: { dateOfBirth: e.date_of_birth ?? null, emergencyName: e.emergency_contact_name ?? null, emergencyPhone: e.emergency_contact_phone ?? null } } : {}),
    assignments: {
      categories: [...catIds].map(cid => ({ id: cid, name: catName.get(cid) ?? 'Unknown category' })),
      direct: catalog.services.filter(s => directIds.has(s.id)).map(s => ({ id: s.id, name: s.name })),
      effective,
    },
    work,
    ...(caps.canSeePay ? { pay: {
      salaryType: e.salary_type ?? null,
      baseSalary: e.base_salary ?? null,
      hourlyRate: e.hourly_rate ?? null,
      revealSalary: e.reveal_salary ?? null,
      salaryDay, salaryDaySupported,
    } } : {}),
    history,
    corrections,
    dmConversationId: dm,
    options: {
      ...(designations ? { designations } : {}),
      ...(caps.canEdit && !light ? { catalog } : {}),
    },
    partial,
  }
  return { status: 'ok', data }
}

async function loadOpenWork(admin: Admin, id: string, limit: number): Promise<NonNullable<ProfileData['work']>> {
  const today = todayISO()
  const [assignRes, reqRes] = await Promise.all([
    admin.from('task_assignments').select('task:task_id ( id, title, status, service_id, task_number )').eq('employee_id', id).limit(500),
    admin.from('task_requests').select('id, title, status, due_date, service_id')
      .eq('assigned_employee_id', id).in('status', OPEN_REQUEST).order('due_date', { ascending: true, nullsFirst: false }).limit(200),
  ])
  if (assignRes.error && !isMissing(assignRes.error)) throw assignRes.error
  if (reqRes.error && !isMissing(reqRes.error)) throw reqRes.error
  const tasks = ((assignRes.data ?? []) as Row[]).map(r => one(r.task) as Row | null)
    .filter((t): t is Row => !!t && OPEN_TASK.includes(t.status))
  const reqs = (reqRes.data ?? []) as Row[]
  const items: OpenItem[] = [
    ...reqs.map(r => ({ kind: 'request' as const, id: r.id, title: r.title ?? 'Request', due: r.due_date ?? null, overdue: !!r.due_date && r.due_date < today, serviceId: r.service_id ?? null })),
    // Tasks carry no due date; only requests can be overdue.
    ...tasks.map(t => ({ kind: 'task' as const, id: t.id, title: t.title ?? (t.task_number ? `Task #${t.task_number}` : 'Task'), due: null, overdue: false, serviceId: t.service_id ?? null })),
  ].sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
  return { openTasks: tasks.length, openRequests: reqs.length, overdue: items.filter(i => i.overdue).length, items: items.slice(0, limit) }
}

async function loadHistory(admin: Admin, id: string): Promise<NonNullable<ProfileData['history']>> {
  const { data, error } = await admin.from('activity_logs')
    .select('id, action, actor_id, created_at, entity_type, detail')
    .eq('subject_id', id).in('entity_type', ['employee', 'auth'])
    .order('created_at', { ascending: false }).limit(25)
  if (error) throw error
  const rows = (data ?? []) as Row[]
  const actorIds = [...new Set(rows.map(r => r.actor_id).filter(Boolean))] as string[]
  const cq = new Map<string, string>()
  if (actorIds.length) {
    const { data: actors } = await admin.from('employees').select('id, cqid').in('id', actorIds)
    for (const a of (actors ?? []) as Row[]) cq.set(a.id, a.cqid)
  }
  // The detail column is read only to tell a restore from a new record; it is never sent.
  return rows.map(r => ({ id: r.id, label: historyLabel(r.action, r.detail), actorCqid: r.actor_id ? cq.get(r.actor_id) ?? null : null, at: r.created_at }))
}

async function loadCorrections(admin: Admin, id: string, current: Row, caps: SubjectCaps): Promise<CorrectionView[]> {
  const { data, error } = await admin.from('profile_change_requests')
    .select('id, status, submitted_at, reviewed_at, reviewed_by, rejection_reason, changes')
    .eq('employee_id', id).order('submitted_at', { ascending: false }).limit(10)
  if (error) { if (isMissing(error)) return []; throw error }
  const rows = (data ?? []) as Row[]
  const reviewerIds = [...new Set(rows.map(r => r.reviewed_by).filter(Boolean))] as string[]
  const cq = new Map<string, string>()
  if (reviewerIds.length) {
    const { data: rv } = await admin.from('employees').select('id, cqid').in('id', reviewerIds)
    for (const a of (rv ?? []) as Row[]) cq.set(a.id, a.cqid)
  }
  const showValues = caps.isSelf || caps.canReview
  return rows.map(r => {
    const ch = (r.changes ?? {}) as { fields?: Record<string, { from: string | null; to: string | null }>; note?: string | null }
    const fields = Object.entries(ch.fields ?? {})
      .filter(([f]) => (CORRECTION_FIELDS as readonly string[]).includes(f))
      .map(([f, v]) => {
        const cur = (current[f] ?? null) as string | null
        return {
          field: f as CorrectionField,
          from: showValues ? v?.from ?? null : null,
          to: showValues ? v?.to ?? null : null,
          current: showValues ? cur : null,
          stale: r.status === 'pending' && (v?.from ?? null) !== cur,
        }
      })
    return {
      id: r.id, status: r.status, submittedAt: r.submitted_at ?? null, reviewedAt: r.reviewed_at ?? null,
      reviewerCqid: r.reviewed_by ? cq.get(r.reviewed_by) ?? null : null,
      reason: r.rejection_reason ?? null, note: ch.note ?? null, fields,
    }
  })
}

/** Read-only: the live 1:1 chat between two people, or null. Never creates one. */
async function findExistingDm(admin: Admin, meId: string, otherId: string): Promise<string | null> {
  const { data: mine } = await admin.from('conversation_members')
    .select('conversation_id, conversation:conversation_id(type, archived_at)').eq('employee_id', meId)
  const dmIds = ((mine ?? []) as Row[])
    .filter(r => { const c = one(r.conversation) as Row | null; return c?.type === 'dm' && !c?.archived_at })
    .map(r => r.conversation_id as string)
  if (!dmIds.length) return null
  const { data: shared } = await admin.from('conversation_members')
    .select('conversation_id').in('conversation_id', dmIds).eq('employee_id', otherId).limit(1)
  return ((shared ?? []) as Row[])[0]?.conversation_id ?? null
}

/**
 * For server actions: the subject's guard facts and this viewer's grants on
 * them, decided the same way the page decides them.
 */
export async function resolveSubject(user: CurrentUser, id: string): Promise<
  | { ok: true; caps: SubjectCaps; row: { id: string; cqid: string; isAdminDesignation: boolean; designationId: string | null; hasAccount: boolean; isArchived: boolean; salaryType: string | null; updatedAt: string | null } }
  | { ok: false; error: string }
> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: 'Employee not found.' }
  const admin = createAdminClient()
  const { data, error } = await admin.from('employees')
    .select('id, cqid, auth_id, is_archived, salary_type, updated_at, designation_id, designation:designation_id ( is_admin )')
    .eq('id', id).maybeSingle()
  if (error) return { ok: false, error: 'Could not check this employee. Try again.' }
  if (!data) return { ok: false, error: 'Employee not found.' }
  const r = data as Row
  const isAdminDesignation = (one(r.designation) as Row | null)?.is_admin === true
  const dcaps = directoryCaps(user)
  let visible = true
  if (user.employeeId !== id && dcaps.canBrowse && !dcaps.seesEveryone) {
    const scoped = await colleagueScope(admin, user, dcaps)
    visible = !scoped || scoped.has(id)
  }
  const caps = subjectCaps(user, { id, isAdminDesignation }, visible)
  if (!caps.canOpen) return { ok: false, error: 'Employee not found.' }
  return { ok: true, caps, row: {
    id, cqid: r.cqid, isAdminDesignation, designationId: r.designation_id ?? null, hasAccount: !!r.auth_id,
    isArchived: r.is_archived === true, salaryType: r.salary_type ?? null, updatedAt: r.updated_at ?? null,
  } }
}
