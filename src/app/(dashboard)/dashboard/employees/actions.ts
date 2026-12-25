'use server'

/**
 * People → Employees: the writes behind the directory and profile.
 *
 * Every action resolves the signed-in viewer and the subject with the same
 * rules the page uses (lib/employees/viewer + load.resolveSubject), refuses
 * "view as", and writes only the columns of one section. Existing account
 * workflows (invite, revoke, reset, archive, restore, assignments) are reused
 * from Settings, not copied.
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser, invalidateUserCache, type CurrentUser } from '@/lib/permissions/check'
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'
import { CRITICAL_PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import { createNotification, notifyAdmins } from '@/lib/notifications/create'
import { loadProfile, resolveSubject, type ProfileData } from '@/lib/employees/load'
import { directoryCaps } from '@/lib/employees/viewer'
import { checkSectionPatch, ADMIN_SECTIONS, type Section } from '@/lib/employees/sections'
import { checkCorrection, staleFields, type CorrectionField } from '@/lib/employees/corrections'
import { buildPhone, phoneDigits } from '@/lib/employees/phone'
import {
  generateInviteToken, revokeInviteToken, restoreEmployee,
} from '../settings/employee-actions'
import { setEmployeeServiceCategories, setEmployeeServices } from '../settings/actions'

type Fail = { ok: false; error: string; field?: string; conflict?: boolean; stale?: string[] }
type Result<T = undefined> = ({ ok: true } & (T extends undefined ? object : { data: T })) | Fail
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const UUID = /^[0-9a-f-]{36}$/i

/** The signed-in writer, or a refusal. Refuses "view as" before any write. */
async function writer(): Promise<{ ok: true; me: CurrentUser } | Fail> {
  const me = await loadCurrentUser()
  if (!me) return { ok: false, error: 'Not signed in.' }
  if (me.isViewAs) return { ok: false, error: PREVIEW_READ_ONLY }
  if (me.isArchived) return { ok: false, error: 'Your account is archived.' }
  return { ok: true, me }
}

function revalidateEmployee(id: string) {
  revalidatePath('/dashboard/employees')
  revalidatePath(`/dashboard/employees/${id}`)
  revalidatePath('/dashboard/profile')
}

async function clearPermissionCache(admin: ReturnType<typeof createAdminClient>, id: string) {
  try {
    const { data } = await admin.from('employees').select('auth_id').eq('id', id).maybeSingle()
    invalidateUserCache((data as Row | null)?.auth_id ?? null)
  } catch { /* the short cache TTL still expires on its own */ }
}

// ── Read helpers the browser calls ───────────────────────────────────────────

/** The quick panel: the same profile, lighter (no history, no editors). */
export async function getQuickProfile(id: string): Promise<Result<ProfileData>> {
  const me = await loadCurrentUser()
  if (!me) return { ok: false, error: 'Not signed in.' }
  try {
    const r = await loadProfile(me, id, { light: true })
    if (r.status !== 'ok') return { ok: false, error: 'This profile is not available to you.' }
    return { ok: true, data: r.data }
  } catch {
    return { ok: false, error: 'Could not load this profile. Try again.' }
  }
}

// ── Section edits ────────────────────────────────────────────────────────────

/**
 * Save one section. `expectedUpdatedAt` is the record version the editor
 * opened: if someone saved in between, nothing is written and the editor is
 * told to reload, so two editors never silently overwrite each other.
 */
export async function saveEmployeeSection(
  id: string,
  section: Section,
  patch: Record<string, unknown>,
  expectedUpdatedAt: string | null,
): Promise<Result<{ updatedAt: string | null }>> {
  const w = await writer()
  if (!w.ok) return w
  const me = w.me
  const subject = await resolveSubject(me, id)
  if (!subject.ok) return subject
  const { caps, row } = subject

  const allowed = section === 'role' ? caps.canAssignDesignation
    : section === 'pay' ? caps.canEditPay
    : caps.canEdit
  if (!allowed) {
    return { ok: false, error: ADMIN_SECTIONS.has(section) ? 'Only an admin can change this.' : 'You cannot edit this person’s details.' }
  }

  const admin = createAdminClient()
  let salaryDaySupported = false
  if (section === 'pay' && 'salary_day' in (patch ?? {})) {
    const probe = await admin.from('employees').select('salary_day').eq('id', id).maybeSingle()
    salaryDaySupported = !probe.error
  }
  const checked = checkSectionPatch(section, patch, { hasAccount: row.hasAccount, currentSalaryType: row.salaryType, salaryDaySupported })
  if (!checked.ok) return checked

  if (section === 'role') {
    const next = checked.patch.designation_id as string | null
    if ((next ?? null) === (row.designationId ?? null)) return { ok: false, error: 'Nothing changed.' }
    let nextIsAdmin = false
    if (next) {
      const { data: d } = await admin.from('designations').select('id, is_admin').eq('id', next).maybeSingle()
      if (!d) return { ok: false, error: 'That designation no longer exists.', field: 'designation_id' }
      nextIsAdmin = (d as Row).is_admin === true
    }
    // Never leave the company without an active admin.
    if (row.isAdminDesignation && !nextIsAdmin) {
      const others = await otherActiveAdmins(admin, id)
      if (others === null) return { ok: false, error: 'Could not check the other admins. Try again.' }
      if (others === 0) return { ok: false, error: 'This is the last active admin. Make someone else an admin first.' }
    }
  }

  if (section === 'contact' && typeof checked.patch.email === 'string') {
    const { data: taken } = await admin.from('employees').select('id').ilike('email', checked.patch.email).neq('id', id).limit(1)
    if (taken?.length) return { ok: false, error: 'Another employee already uses this email.', field: 'email' }
  }

  let q = admin.from('employees').update(checked.patch).eq('id', id)
  q = expectedUpdatedAt ? q.eq('updated_at', expectedUpdatedAt) : q.is('updated_at', null)
  const { data: saved, error } = await q.select('updated_at')
  if (error) return { ok: false, error: 'Could not save. Your changes are still here; try again.' }
  if (!saved?.length) {
    return { ok: false, conflict: true, error: 'Someone else saved this profile after you opened it. Reload to see their changes, then make yours again.' }
  }

  const fields = Object.keys(checked.patch)
  void logActivity({
    actorId: me.employeeId, subjectId: id, entityType: 'employee', entityId: id,
    action: section === 'role' ? 'designation_changed' : section === 'pay' ? 'pay_changed' : 'edited',
    // Which fields changed, never their values: activity is widely readable.
    detail: section === 'role'
      ? { section, from_designation_id: row.designationId, to_designation_id: checked.patch.designation_id }
      : { section, fields },
  })
  if (section === 'role') await clearPermissionCache(admin, id)
  revalidateEmployee(id)
  if (section === 'pay') revalidatePath('/dashboard/payroll')
  return { ok: true, data: { updatedAt: (saved[0] as Row).updated_at ?? null } }
}

async function otherActiveAdmins(admin: ReturnType<typeof createAdminClient>, exceptId: string): Promise<number | null> {
  const { data, error } = await admin.from('employees')
    .select('id, auth_id, designation:designation_id ( is_admin )')
    .eq('is_archived', false).neq('id', exceptId)
  if (error) return null
  return ((data ?? []) as Row[]).filter(e => {
    const d = Array.isArray(e.designation) ? e.designation[0] : e.designation
    return d?.is_admin === true && !!e.auth_id
  }).length
}

// ── Assignments ──────────────────────────────────────────────────────────────

/**
 * Departments (service categories) and direct services, saved in two steps
 * through the existing diff-based actions. An omitted list is left untouched.
 * Each step reports on its own, so a failed second step never hides that the
 * first one saved, and a retry re-sends the same lists (idempotent).
 */
export async function saveAssignments(
  id: string,
  input: { categoryIds?: string[]; serviceIds?: string[] },
): Promise<Result<{ categories: 'saved' | 'unchanged' | string; services: 'saved' | 'unchanged' | string }>> {
  const w = await writer()
  if (!w.ok) return w
  const subject = await resolveSubject(w.me, id)
  if (!subject.ok) return subject
  if (!subject.caps.canEdit) return { ok: false, error: 'You cannot change this person’s assignments.' }
  const clean = (ids?: string[]) => ids === undefined ? undefined : [...new Set(ids.filter(x => UUID.test(x)))]
  const cats = clean(input.categoryIds)
  const svcs = clean(input.serviceIds)

  let categories: string = 'unchanged'
  let services: string = 'unchanged'
  if (cats) {
    const r = await setEmployeeServiceCategories(id, cats)
    categories = r.ok ? 'saved' : (r.error ?? 'Could not save departments.')
  }
  if (svcs) {
    const r = await setEmployeeServices(id, svcs)
    services = r.ok ? 'saved' : (r.error ?? 'Could not save services.')
  }
  revalidateEmployee(id)
  const failed = [categories, services].filter(x => x !== 'saved' && x !== 'unchanged')
  if (failed.length) {
    return { ok: false, error: `${categories === 'saved' ? 'Departments saved. ' : ''}${services === 'saved' ? 'Services saved. ' : ''}${failed.join(' ')} Try again; what saved stays saved.` }
  }
  return { ok: true, data: { categories, services } }
}

// ── Add employee ─────────────────────────────────────────────────────────────

export interface NewEmployeeInput {
  /** Generated in the browser once per form, so a retry cannot create a second person. */
  clientId: string
  name: string
  email: string
  phoneCountry?: string
  phone?: string
  joinedDate?: string | null
  designationId?: string | null
  categoryIds?: string[]
  serviceIds?: string[]
  prepareInvite?: boolean
}

export interface NewEmployeeResult {
  id: string
  cqid: string
  reused: boolean
  assignments: string
  invite?: { url: string; expiresAt: string } | { error: string }
}

export async function createEmployeeRecord(input: NewEmployeeInput): Promise<Result<NewEmployeeResult>> {
  const w = await writer()
  if (!w.ok) return w
  const me = w.me
  const caps = directoryCaps(me)
  if (!caps.canCreate) return { ok: false, error: 'You cannot add employees.' }
  if (!UUID.test(input.clientId ?? '')) return { ok: false, error: 'Reload the form and try again.' }

  const name = (input.name ?? '').replace(/\s+/g, ' ').trim()
  if (!name) return { ok: false, error: 'Enter the person’s name.', field: 'name' }
  if (name.length > 120) return { ok: false, error: 'The name is too long.', field: 'name' }
  const email = (input.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Enter a valid email.', field: 'email' }
  let phone: string | null = null
  if (input.phone?.trim()) {
    const p = buildPhone(input.phoneCountry ?? '', input.phone)
    if (!p.ok) return { ok: false, error: p.error, field: 'phone' }
    phone = p.value
  }
  if (input.joinedDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.joinedDate)) return { ok: false, error: 'Use a full joining date.', field: 'joined_date' }
  if (input.designationId && !caps.canAssignDesignation) return { ok: false, error: 'Only an admin can set a designation.', field: 'designation_id' }
  if (input.designationId && !UUID.test(input.designationId)) return { ok: false, error: 'Choose a designation.', field: 'designation_id' }

  const admin = createAdminClient()

  // A retry of the same form returns the person it already created.
  const { data: existing } = await admin.from('employees').select('id, cqid').eq('id', input.clientId).maybeSingle()
  let id: string, cqid: string, reused = false
  if (existing) {
    id = (existing as Row).id; cqid = (existing as Row).cqid; reused = true
  } else {
    const { data: dup } = await admin.from('employees').select('id').ilike('email', email).limit(1)
    if (dup?.length) return { ok: false, error: 'An employee with this email already exists, maybe archived. Search for them instead of adding a new record.', field: 'email' }
    // CQID comes from the database default (next_cqid()), never from the list.
    const { data: created, error } = await admin.from('employees').insert({
      id: input.clientId, name, email, phone,
      joined_date: input.joinedDate || null,
      ...(input.designationId ? { designation_id: input.designationId } : {}),
      is_active: true, is_archived: false,
    }).select('id, cqid').single()
    if (error || !created) {
      if ((error as { code?: string } | null)?.code === '23505') {
        const { data: again } = await admin.from('employees').select('id, cqid').eq('id', input.clientId).maybeSingle()
        if (again) { id = (again as Row).id; cqid = (again as Row).cqid; reused = true }
        else return { ok: false, error: 'An employee with these details already exists.' }
      } else return { ok: false, error: 'Could not add this employee. Nothing was saved; try again.' }
    } else {
      id = (created as Row).id; cqid = (created as Row).cqid
      void logActivity({
        actorId: me.employeeId, subjectId: id, entityType: 'employee', entityId: id,
        action: 'employee_created', detail: { cqid },   // CQID only: the name stays out of activity
      })
    }
  }

  let assignments = 'none'
  if (caps.canEdit && ((input.categoryIds?.length ?? 0) || (input.serviceIds?.length ?? 0))) {
    const r = await saveAssignments(id!, { categoryIds: input.categoryIds ?? [], serviceIds: input.serviceIds ?? [] })
    assignments = r.ok ? 'saved' : r.error
  }

  let invite: NewEmployeeResult['invite']
  if (input.prepareInvite && caps.canInvite) {
    const r = await prepareInvite(id!)
    invite = r.ok ? r.data : { error: r.error }
  }

  revalidatePath('/dashboard/employees')
  return { ok: true, data: { id: id!, cqid: cqid!, reused, assignments, invite } }
}

/**
 * Possible duplicates for the Add sheet, by email or phone only, and only for
 * viewers who may see contact details. Names are never compared: that would
 * reveal whether a private name exists.
 */
export async function findPossibleDuplicates(email: string, phone: string): Promise<Result<{ id: string; cqid: string; archived: boolean; match: 'email' | 'phone' }[]>> {
  const me = await loadCurrentUser()
  const caps = directoryCaps(me)
  if (!me || !caps.canCreate || !caps.canSeeContacts) return { ok: true, data: [] }
  const admin = createAdminClient()
  const out: { id: string; cqid: string; archived: boolean; match: 'email' | 'phone' }[] = []
  const e = (email ?? '').trim().toLowerCase()
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
    const { data } = await admin.from('employees').select('id, cqid, is_archived').ilike('email', e).limit(3)
    for (const r of (data ?? []) as Row[]) out.push({ id: r.id, cqid: r.cqid, archived: r.is_archived === true, match: 'email' })
  }
  const digits = phoneDigits(phone).replace(/^0+/, '')
  if (digits.length >= 8) {
    const tail = digits.slice(-8)
    const { data } = await admin.from('employees').select('id, cqid, is_archived, phone').not('phone', 'is', null).limit(1000)
    for (const r of (data ?? []) as Row[]) {
      if (phoneDigits(r.phone).endsWith(tail) && !out.some(o => o.id === r.id)) out.push({ id: r.id, cqid: r.cqid, archived: r.is_archived === true, match: 'phone' })
    }
  }
  return { ok: true, data: out.slice(0, 5) }
}

// ── Invitations ──────────────────────────────────────────────────────────────

/**
 * Create or replace the invitation (7 days, the existing lifetime). Replacing
 * overwrites the stored token, so the previous link stops working. The link is
 * returned once, to this explicit action; it is never preloaded.
 */
export async function prepareInvite(id: string): Promise<Result<{ url: string; expiresAt: string }>> {
  const w = await writer()
  if (!w.ok) return w
  const subject = await resolveSubject(w.me, id)
  if (!subject.ok) return subject
  if (!subject.caps.canInvite) return { ok: false, error: 'You cannot invite this person.' }
  const r = await generateInviteToken(id)
  if (!r.ok || !r.data) return { ok: false, error: r.error ?? 'Could not prepare the invitation.' }
  void logActivity({ actorId: w.me.employeeId, subjectId: id, entityType: 'employee', entityId: id, action: 'invite_created', detail: { expires_at: r.data.expiresAt } })
  revalidateEmployee(id)
  return { ok: true, data: { url: r.data.url, expiresAt: r.data.expiresAt } }
}

export async function revokeInvite(id: string): Promise<Result> {
  const w = await writer()
  if (!w.ok) return w
  const subject = await resolveSubject(w.me, id)
  if (!subject.ok) return subject
  if (!subject.caps.canInvite) return { ok: false, error: 'You cannot change this person’s invitation.' }
  const r = await revokeInviteToken(id)
  if (!r.ok) return { ok: false, error: r.error ?? 'Could not revoke the invitation.' }
  void logActivity({ actorId: w.me.employeeId, subjectId: id, entityType: 'employee', entityId: id, action: 'invite_revoked' })
  revalidateEmployee(id)
  return { ok: true }
}

// ── Access ───────────────────────────────────────────────────────────────────

export interface AccessModule { module: string; granted: { key: string; label: string; critical: boolean }[] }
export interface AccessSummary {
  designationName: string | null
  isAdmin: boolean
  total: number
  catalogSize: number
  modules: AccessModule[]
  serviceScope: 'all' | 'assigned'
}

async function permissionsOf(admin: ReturnType<typeof createAdminClient>, designationId: string | null): Promise<{ isAdmin: boolean; name: string | null; keys: Set<string> }> {
  if (!designationId) return { isAdmin: false, name: null, keys: new Set() }
  const { data: d } = await admin.from('designations').select('id, name, is_admin').eq('id', designationId).maybeSingle()
  if (!d) return { isAdmin: false, name: null, keys: new Set() }
  if ((d as Row).is_admin === true) {
    const { data: all } = await admin.from('permissions').select('key')
    return { isAdmin: true, name: (d as Row).name, keys: new Set(((all ?? []) as Row[]).map(p => p.key)) }
  }
  const { data: dp } = await admin.from('designation_permissions')
    .select('allowed, permission:permission_id(key)').eq('designation_id', designationId).eq('allowed', true)
  const keys = new Set<string>()
  for (const r of (dp ?? []) as Row[]) {
    const k = (Array.isArray(r.permission) ? r.permission[0] : r.permission)?.key
    if (k) keys.add(k)
  }
  return { isAdmin: false, name: (d as Row).name, keys }
}

async function catalog(admin: ReturnType<typeof createAdminClient>) {
  const { data } = await admin.from('permissions').select('key, label, module, display_order').order('display_order')
  return (data ?? []) as Row[]
}

function group(keys: Set<string>, cat: Row[]): AccessModule[] {
  const by = new Map<string, AccessModule>()
  for (const p of cat) {
    if (!keys.has(p.key)) continue
    const m = by.get(p.module) ?? by.set(p.module, { module: p.module, granted: [] }).get(p.module)!
    m.granted.push({ key: p.key, label: p.label ?? p.key, critical: CRITICAL_PERMS.has(p.key) })
  }
  return [...by.values()]
}

/** "What can this person access?" — read-only, admin only (same rule as Access Preview). */
export async function getAccessSummary(id: string): Promise<Result<AccessSummary>> {
  const me = await loadCurrentUser()
  if (!me?.isAdmin) return { ok: false, error: 'Only admins can see a person’s access.' }
  const subject = await resolveSubject(me, id)
  if (!subject.ok) return subject
  const admin = createAdminClient()
  const [perm, cat] = await Promise.all([permissionsOf(admin, subject.row.designationId), catalog(admin)])
  return { ok: true, data: {
    designationName: perm.name, isAdmin: perm.isAdmin, total: perm.keys.size, catalogSize: cat.length,
    modules: group(perm.keys, cat),
    serviceScope: perm.isAdmin || perm.keys.has('tasks.view_all') ? 'all' : 'assigned',
  } }
}

/** Access gained and lost if this person moved to another designation. Changes nothing. */
export async function previewDesignationChange(id: string, designationId: string | null): Promise<Result<{ gained: AccessModule[]; lost: AccessModule[]; toAdmin: boolean; fromAdmin: boolean }>> {
  const me = await loadCurrentUser()
  if (!me?.isAdmin) return { ok: false, error: 'Only admins can change designations.' }
  const subject = await resolveSubject(me, id)
  if (!subject.ok) return subject
  const admin = createAdminClient()
  const [from, to, cat] = await Promise.all([permissionsOf(admin, subject.row.designationId), permissionsOf(admin, designationId), catalog(admin)])
  const gained = new Set([...to.keys].filter(k => !from.keys.has(k)))
  const lost = new Set([...from.keys].filter(k => !to.keys.has(k)))
  return { ok: true, data: { gained: group(gained, cat), lost: group(lost, cat), toAdmin: to.isAdmin, fromAdmin: from.isAdmin } }
}

// ── Archive and restore ──────────────────────────────────────────────────────

export interface ArchiveStep { step: string; ok: boolean; note?: string }

/**
 * Archive with every access path closed, each step reported on its own.
 * Safe to run again: a step that already happened succeeds again, so "Retry"
 * finishes an operation that failed half way. Work stays assigned; history,
 * authorship, pay and commissions are never changed.
 */
export async function archiveEmployeeWithChecks(id: string): Promise<Result<{ steps: ArchiveStep[]; complete: boolean }>> {
  const w = await writer()
  if (!w.ok) return w
  const subject = await resolveSubject(w.me, id)
  if (!subject.ok) return subject
  if (!subject.caps.canArchive) return { ok: false, error: subject.caps.isSelf ? 'You cannot archive yourself.' : 'You cannot archive this person.' }
  const admin = createAdminClient()
  if (subject.row.isAdminDesignation) {
    const others = await otherActiveAdmins(admin, id)
    if (others === null) return { ok: false, error: 'Could not check the other admins. Try again.' }
    if (others === 0) return { ok: false, error: 'This is the last active admin, so they cannot be archived.' }
  }

  const steps: ArchiveStep[] = []
  const { data: emp } = await admin.from('employees').select('auth_id').eq('id', id).maybeSingle()
  const authId = (emp as Row | null)?.auth_id as string | null

  const main = await admin.from('employees')
    .update({ is_archived: true, is_active: false, archived_at: new Date().toISOString(), invite_token: null, invite_token_expires_at: null })
    .eq('id', id)
  steps.push({ step: 'Marked archived and unused invitation removed', ok: !main.error })
  if (main.error) return { ok: true, data: { steps, complete: false } }

  const feed = await admin.from('employees').update({ calendar_feed_token: null }).eq('id', id)
  steps.push({ step: 'Calendar feed link turned off', ok: !feed.error || ['42703', 'PGRST204'].includes(feed.error.code ?? '') })
  const keys = await admin.from('ad_saver_keys').update({ revoked_at: new Date().toISOString() }).eq('employee_id', id).is('revoked_at', null)
  steps.push({ step: 'Browser extension keys revoked', ok: !keys.error || ['42P01', 'PGRST205'].includes(keys.error.code ?? '') })
  if (authId) {
    let banned = false
    try {
      const r = await admin.auth.admin.updateUserById(authId, { ban_duration: '876600h' })
      banned = !r.error
    } catch { banned = false }
    steps.push({ step: 'Sign-in blocked', ok: banned, note: banned ? 'Open sessions stop working on their next page load.' : 'The account could not be blocked. Retry.' })
    invalidateUserCache(authId)
  }

  void logActivity({ actorId: w.me.employeeId, subjectId: id, entityType: 'employee', entityId: id, action: 'employee_archived', detail: { complete: steps.every(s => s.ok) } })
  revalidateEmployee(id)
  return { ok: true, data: { steps, complete: steps.every(s => s.ok) } }
}

/** Restore the same person and CQID. Revoked links stay revoked; a new invite is a separate step. */
export async function restoreEmployeeRecord(id: string): Promise<Result> {
  const w = await writer()
  if (!w.ok) return w
  const subject = await resolveSubject(w.me, id)
  if (!subject.ok) return subject
  if (!subject.caps.canArchive) return { ok: false, error: 'You cannot restore this person.' }
  const r = await restoreEmployee(id)
  if (!r.ok) return { ok: false, error: r.error ?? 'Could not restore.' }
  revalidateEmployee(id)
  return { ok: true }
}

// ── Self-service corrections ─────────────────────────────────────────────────

/** An employee asks to correct their own details. The record is unchanged until approved. */
export async function submitCorrection(proposed: Record<string, unknown>, note: string | null): Promise<Result> {
  const w = await writer()
  if (!w.ok) return w
  const me = w.me
  const admin = createAdminClient()
  const { data: pending } = await admin.from('profile_change_requests').select('id').eq('employee_id', me.employeeId).eq('status', 'pending').limit(1)
  if (pending?.length) return { ok: false, error: 'You already have a correction waiting. Cancel it first to send a new one.' }
  const { data: cur, error } = await admin.from('employees')
    .select('phone, date_of_birth, emergency_contact_name, emergency_contact_phone').eq('id', me.employeeId).maybeSingle()
  if (error || !cur) return { ok: false, error: 'Could not read your details. Try again.' }
  const checked = checkCorrection(proposed, cur as Row)
  if (!checked.ok) return checked
  const cleanNote = (note ?? '').trim().slice(0, 300) || null
  const { data: inserted, error: insErr } = await admin.from('profile_change_requests')
    .insert({ employee_id: me.employeeId, changes: { fields: checked.fields, note: cleanNote }, status: 'pending' })
    .select('id').single()
  if (insErr || !inserted) return { ok: false, error: 'Could not send your request. Try again.' }

  void logActivity({ actorId: me.employeeId, subjectId: me.employeeId, entityType: 'employee', entityId: me.employeeId, action: 'correction_requested', detail: { fields: Object.keys(checked.fields) } })
  // No values in the notification, only who asked.
  const notice = { type: 'profile_correction', title: 'Profile correction requested', message: `${me.cqid} asked to correct their details.`, link: `/dashboard/employees/${me.employeeId}#corrections`, sourceKey: `pcr:${(inserted as Row).id}` }
  void notifyAdmins(notice)
  void notifyReviewers(admin, me.employeeId, notice)
  revalidateEmployee(me.employeeId)
  return { ok: true }
}

/** Reviewers who are not admins (admins are notified by notifyAdmins). */
async function notifyReviewers(admin: ReturnType<typeof createAdminClient>, exceptId: string, notice: { type: string; title: string; message: string; link: string; sourceKey: string }) {
  try {
    const { data: perm } = await admin.from('permissions').select('id').eq('key', 'employees.review_change_requests').maybeSingle()
    if (!perm) return
    const { data: dps } = await admin.from('designation_permissions').select('designation_id').eq('permission_id', (perm as Row).id).eq('allowed', true)
    const dIds = ((dps ?? []) as Row[]).map(r => r.designation_id)
    if (!dIds.length) return
    const { data: people } = await admin.from('employees').select('id, designation:designation_id ( is_admin )')
      .in('designation_id', dIds).eq('is_archived', false).eq('is_active', true)
    for (const p of (people ?? []) as Row[]) {
      const d = Array.isArray(p.designation) ? p.designation[0] : p.designation
      if (p.id !== exceptId && d?.is_admin !== true) await createNotification({ ...notice, employeeId: p.id })
    }
  } catch { /* a missed bell never blocks the request */ }
}

export async function cancelCorrection(requestId: string): Promise<Result> {
  const w = await writer()
  if (!w.ok) return w
  const admin = createAdminClient()
  // Only the requester, only while pending. The table allows pending/approved/rejected,
  // so a cancelled request is removed rather than relabelled.
  const { data, error } = await admin.from('profile_change_requests').delete()
    .eq('id', requestId).eq('employee_id', w.me.employeeId).eq('status', 'pending').select('id')
  if (error) return { ok: false, error: 'Could not cancel. Try again.' }
  if (!data?.length) return { ok: false, error: 'This request was already reviewed.' }
  void logActivity({ actorId: w.me.employeeId, subjectId: w.me.employeeId, entityType: 'employee', entityId: w.me.employeeId, action: 'correction_cancelled' })
  revalidateEmployee(w.me.employeeId)
  return { ok: true }
}

/**
 * Approve or decline. Approval applies only the requested fields, once: the
 * status flips from pending in the same guarded update, so a second click (or
 * a second reviewer) cannot apply it again. A stale request (the record moved
 * on since it was made) is refused unless the reviewer has seen the conflict
 * and chooses to apply it anyway.
 */
export async function reviewCorrection(
  requestId: string,
  decision: 'approve' | 'decline',
  opts: { reason?: string | null; applyDespiteChanges?: boolean } = {},
): Promise<Result<{ stale?: CorrectionField[] }>> {
  const w = await writer()
  if (!w.ok) return w
  const me = w.me
  const admin = createAdminClient()
  const { data: req } = await admin.from('profile_change_requests').select('id, employee_id, status, changes').eq('id', requestId).maybeSingle()
  if (!req) return { ok: false, error: 'Request not found.' }
  const r = req as Row
  if (r.employee_id === me.employeeId) return { ok: false, error: 'You cannot review your own request.' }
  const subject = await resolveSubject(me, r.employee_id)
  if (!subject.ok) return subject
  if (!subject.caps.canReview) return { ok: false, error: 'You cannot review this request.' }
  if (r.status !== 'pending') return { ok: false, error: 'This request was already reviewed.' }
  // Approving writes the record, so it also needs the right to edit this person (admin records need an admin).
  if (decision === 'approve' && subject.row.isAdminDesignation && !me.isAdmin) return { ok: false, error: 'Only an admin can change an admin’s details.' }

  const fields = ((r.changes ?? {}) as Row).fields as Partial<Record<CorrectionField, { from: string | null; to: string | null }>> ?? {}
  const now = new Date().toISOString()

  if (decision === 'decline') {
    const { data: done } = await admin.from('profile_change_requests')
      .update({ status: 'rejected', reviewed_by: me.employeeId, reviewed_at: now, rejection_reason: (opts.reason ?? '').trim().slice(0, 300) || null })
      .eq('id', requestId).eq('status', 'pending').select('id')
    if (!done?.length) return { ok: false, error: 'This request was already reviewed.' }
    void logActivity({ actorId: me.employeeId, subjectId: r.employee_id, entityType: 'employee', entityId: r.employee_id, action: 'correction_declined' })
    void createNotification({ employeeId: r.employee_id, type: 'profile_correction', title: 'Your correction was declined', message: 'Open My Profile to see why.', link: '/dashboard/profile' })
    revalidateEmployee(r.employee_id)
    return { ok: true, data: {} }
  }

  const { data: cur } = await admin.from('employees')
    .select('phone, date_of_birth, emergency_contact_name, emergency_contact_phone').eq('id', r.employee_id).maybeSingle()
  if (!cur) return { ok: false, error: 'Employee not found.' }
  const stale = staleFields(fields, cur as Row)
  if (stale.length && !opts.applyDespiteChanges) {
    return { ok: false, conflict: true, stale, error: 'These details changed after the request was made. Check the current values before applying.' }
  }
  // Re-validate on the way in: only allowed fields, normalised values.
  const proposed: Record<string, unknown> = {}
  for (const [f, v] of Object.entries(fields)) proposed[f] = v?.to ?? null
  const checked = checkCorrection(proposed, {})
  const patch: Record<string, string | null> = {}
  if (checked.ok) for (const [f, v] of Object.entries(checked.fields)) patch[f] = v?.to ?? null
  for (const f of Object.keys(fields)) if (!(f in patch) && (fields as Row)[f]?.to == null) patch[f] = null

  // Claim the request first: only one approval can win.
  const { data: claimed } = await admin.from('profile_change_requests')
    .update({ status: 'approved', reviewed_by: me.employeeId, reviewed_at: now })
    .eq('id', requestId).eq('status', 'pending').select('id')
  if (!claimed?.length) return { ok: false, error: 'This request was already reviewed.' }
  const { error: upErr } = await admin.from('employees').update(patch).eq('id', r.employee_id)
  if (upErr) {
    // Put the request back so it can be applied again.
    await admin.from('profile_change_requests').update({ status: 'pending', reviewed_by: null, reviewed_at: null }).eq('id', requestId)
    return { ok: false, error: 'Could not apply the change. The request is still waiting; try again.' }
  }
  void logActivity({ actorId: me.employeeId, subjectId: r.employee_id, entityType: 'employee', entityId: r.employee_id, action: 'correction_approved', detail: { fields: Object.keys(patch) } })
  void createNotification({ employeeId: r.employee_id, type: 'profile_correction', title: 'Your correction was approved', message: 'Your profile is updated.', link: '/dashboard/profile' })
  revalidateEmployee(r.employee_id)
  return { ok: true, data: {} }
}
