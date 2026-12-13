'use server'

import { randomBytes } from 'crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { headers } from 'next/headers'
import { requirePermission } from '@/lib/permissions/check'
import { requireSignedIn } from '@/lib/permissions/signed-in'
import { logActivity } from '@/lib/activity/log'
import { TEMP_PASSWORD_FLAG } from '@/lib/auth/temp-password'
import { AVATAR_BUCKET, AVATAR_FOLDER, isAllowedAvatar } from '@/lib/avatars/rules'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
}

/**
 * An admin's account is changed only by an admin.
 *
 * employees.edit and employees.archive can be held by a non-admin (HR, an
 * office manager). Without this they could reset an admin's password and sign
 * in as them, issue themselves the invite link of a not-yet-registered admin,
 * or lock an admin out by archiving them.
 */
const ADMIN_ACCOUNT_REFUSAL = 'Only an admin can change an admin’s account.'

function isAdminDesignation(designation: unknown): boolean {
  const d = Array.isArray(designation) ? designation[0] : designation
  return (d as { is_admin?: boolean | null } | null | undefined)?.is_admin === true
}

/**
 * Generate (or regenerate) a 7-day invite token for an employee that hasn't registered yet.
 * Returns the registration link.
 */
export async function generateInviteToken(employeeId: string): Promise<ActionResult<{ token: string; url: string; expiresAt: string }>> {
  const auth = await requirePermission('employees.edit')
  if (!auth.ok) return { ok: false, error: auth.error }

  const admin = createAdminClient()
  const { data: emp } = await admin
    .from('employees')
    .select('id, auth_id, is_archived, designation:designation_id ( is_admin )')
    .eq('id', employeeId)
    .maybeSingle()
  if (!emp) return { ok: false, error: 'Employee not found.' }
  // Whoever opens the link becomes this employee, admin designation included.
  if (!auth.isAdmin && isAdminDesignation(emp.designation)) return { ok: false, error: ADMIN_ACCOUNT_REFUSAL }
  if (emp.auth_id) return { ok: false, error: 'Employee is already registered.' }
  if (emp.is_archived) return { ok: false, error: 'Cannot invite archived employee.' }

  const token = crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  const { error } = await admin
    .from('employees')
    .update({ invite_token: token, invite_token_expires_at: expiresAt })
    .eq('id', employeeId)
  if (error) return { ok: false, error: error.message }

  // The configured address first, as everywhere else that builds an outbound
  // link. The Host header is whatever the caller sent, so a link built from it
  // can point a new employee at someone else's site with a live token in it;
  // it is the fallback only for a setup with no address configured.
  let origin = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '')
  if (!origin) {
    const hdrs = await headers()
    const host  = hdrs.get('host') || ''
    const isLocal = host.startsWith('localhost') || host.startsWith('127.')
    const proto = hdrs.get('x-forwarded-proto') || (isLocal ? 'http' : 'https')
    origin = `${proto}://${host}`
  }

  const url = `${origin}/register/${token}`
  return { ok: true, data: { token, url, expiresAt } }
}

export async function revokeInviteToken(employeeId: string): Promise<ActionResult> {
  const auth = await requirePermission('employees.edit')
  if (!auth.ok) return { ok: false, error: auth.error }
  const admin = createAdminClient()
  if (!auth.isAdmin) {
    const { data: emp } = await admin
      .from('employees')
      .select('id, designation:designation_id ( is_admin )')
      .eq('id', employeeId)
      .maybeSingle()
    if (!emp) return { ok: false, error: 'Employee not found.' }
    if (isAdminDesignation(emp.designation)) return { ok: false, error: ADMIN_ACCOUNT_REFUSAL }
  }
  const { error } = await admin
    .from('employees')
    .update({ invite_token: null, invite_token_expires_at: null })
    .eq('id', employeeId)
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}

export async function archiveEmployee(employeeId: string): Promise<ActionResult> {
  const auth = await requirePermission('employees.archive')
  if (!auth.ok) return { ok: false, error: auth.error }

  const admin = createAdminClient()
  const { data: emp } = await admin
    .from('employees')
    .select('id, auth_id, designation:designation_id ( is_admin )')
    .eq('id', employeeId)
    .maybeSingle()
  if (!emp) return { ok: false, error: 'Employee not found.' }
  if (!auth.isAdmin && isAdminDesignation(emp.designation)) return { ok: false, error: ADMIN_ACCOUNT_REFUSAL }

  // Soft-archive
  const { error: updateErr } = await admin
    .from('employees')
    .update({ is_archived: true, archived_at: new Date().toISOString(), is_active: false })
    .eq('id', employeeId)
  if (updateErr) return { ok: false, error: updateErr.message }

  // Revoke the tokens that work without a sign-in: the posting calendar feed
  // and the Ad Saver extension keys. Separate writes so a missing column on
  // an older database cannot undo the archive itself.
  await admin.from('employees').update({ calendar_feed_token: null }).eq('id', employeeId)
  await admin.from('ad_saver_keys').update({ revoked_at: new Date().toISOString() })
    .eq('employee_id', employeeId).is('revoked_at', null)

  // Block auth login if registered
  if (emp.auth_id) {
    await admin.auth.admin.updateUserById(emp.auth_id, {
      ban_duration: '876600h', // ~100 years
    }).catch(() => {})
  }

  // Log: employee archived (fire-and-forget)
  void logActivity({
    actorId:    auth.employeeId,
    subjectId:  employeeId,
    entityType: 'employee',
    entityId:   employeeId,
    action:     'employee_archived',
  })

  return { ok: true }
}

export async function restoreEmployee(employeeId: string): Promise<ActionResult> {
  const auth = await requirePermission('employees.archive')
  if (!auth.ok) return { ok: false, error: auth.error }

  const admin = createAdminClient()
  const { data: emp } = await admin
    .from('employees')
    .select('id, auth_id, designation:designation_id ( is_admin )')
    .eq('id', employeeId)
    .maybeSingle()
  if (!emp) return { ok: false, error: 'Employee not found.' }
  if (!auth.isAdmin && isAdminDesignation(emp.designation)) return { ok: false, error: ADMIN_ACCOUNT_REFUSAL }

  const { error: updateErr } = await admin
    .from('employees')
    .update({ is_archived: false, archived_at: null, is_active: true })
    .eq('id', employeeId)
  if (updateErr) return { ok: false, error: updateErr.message }

  if (emp.auth_id) {
    await admin.auth.admin.updateUserById(emp.auth_id, {
      ban_duration: 'none',
    }).catch(() => {})
  }

  // Log: employee restored (fire-and-forget)
  void logActivity({
    actorId:    auth.employeeId,
    subjectId:  employeeId,
    entityType: 'employee',
    entityId:   employeeId,
    action:     'employee_created',
    detail:     { event: 'restored_from_archive' },
  })

  return { ok: true }
}

export async function adminResetPassword(employeeId: string): Promise<ActionResult<{ tempPassword: string }>> {
  const auth = await requirePermission('employees.edit')
  if (!auth.ok) return { ok: false, error: auth.error }

  const admin = createAdminClient()
  const { data: emp } = await admin
    .from('employees')
    .select('id, auth_id, designation:designation_id ( is_admin )')
    .eq('id', employeeId)
    .maybeSingle()
  if (!emp || !emp.auth_id) return { ok: false, error: 'Employee has no account yet.' }
  // The temporary password is handed back to the caller, so resetting an
  // admin's is the same as signing in as that admin.
  if (!auth.isAdmin && isAdminDesignation(emp.designation)) return { ok: false, error: ADMIN_ACCOUNT_REFUSAL }

  // 96 random bits. It was 'cirqle-' plus 8 hex characters (32 bits), which is
  // few enough to guess against the sign-in form before the person changes it.
  const tempPassword = randomBytes(12).toString('base64url')
  // Flag it as temporary so, after signing in, they are offered (not forced)
  // to set their own. See lib/auth/temp-password.ts.
  const { data: authUser } = await admin.auth.admin.getUserById(emp.auth_id)
  const { error } = await admin.auth.admin.updateUserById(emp.auth_id, {
    password: tempPassword,
    app_metadata: { ...(authUser?.user?.app_metadata ?? {}), [TEMP_PASSWORD_FLAG]: true },
  })
  if (error) return { ok: false, error: error.message }
  return { ok: true, data: { tempPassword } }
}

/**
 * Update an employee's avatar_url (preset ID or uploaded photo URL).
 * Employees can update their own; admins can update anyone's.
 */
export async function updateEmployeeAvatar(employeeId: string, avatarUrl: string | null): Promise<ActionResult> {
  // Changing your own picture asks for no permission, so the preview is refused here.
  const signedIn = await requireSignedIn()
  if (!signedIn.ok) return signedIn
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: 'Not signed in.' }

  const admin = createAdminClient()

  // Check ownership (own record) or admin permission
  const { data: self } = await admin.from('employees').select('id').eq('auth_id', user.id).maybeSingle()
  const isSelf = self?.id === employeeId

  if (!isSelf) {
    const auth = await requirePermission('employees.edit')
    if (!auth.ok) return { ok: false, error: auth.error }
  }

  // A picture is nothing, a built-in illustration, or a photo that person
  // uploaded to their own folder. Any other address is refused.
  const storageOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL ?? null
  if (!isAllowedAvatar(avatarUrl, employeeId, storageOrigin)) {
    return { ok: false, error: 'That picture cannot be used.' }
  }

  const { error } = await admin
    .from('employees')
    .update({ avatar_url: avatarUrl })
    .eq('id', employeeId)

  if (error) return { ok: false, error: error.message }

  // Photos this person uploaded earlier are no longer shown anywhere: remove
  // them. Tidying up is never a reason to fail the save.
  try {
    const folder = `${AVATAR_FOLDER}/${employeeId}`
    const keep = avatarUrl?.startsWith('https://') ? avatarUrl.split('/').pop() : null
    const { data: files } = await admin.storage.from(AVATAR_BUCKET).list(folder)
    const stale = (files ?? []).filter(f => f.name !== keep).map(f => `${folder}/${f.name}`)
    if (stale.length) await admin.storage.from(AVATAR_BUCKET).remove(stale)
  } catch { /* the old files stay; nothing shows them */ }

  return { ok: true }
}
