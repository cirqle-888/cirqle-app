import { createAdminClient } from '@/lib/supabase/admin'
import { requireAdmin } from '@/lib/permissions/check'

/**
 * The rules for writing an `employees` row on the service role, shared by the
 * Settings employee form and the bulk import screen so the two cannot drift.
 */

/** Columns a server action may write. auth_id is never one of them. */
export const PERMITTED_EMPLOYEE_FIELDS = new Set([
  'name', 'email', 'phone', 'cqid', 'designation_id', 'role',
  'joined_date', 'date_of_birth', 'avatar_url', 'emergency_contact_name',
  'emergency_contact_phone', 'bank_details', 'base_salary', 'hourly_rate',
  'salary_type', 'reveal_salary', 'is_active', 'is_archived',
  'performance_rating', 'current_workspace_id',
])

/** Columns that grant access or set pay: only an admin may write them. */
export const PRIVILEGE_ESCALATING_FIELDS = new Set([
  'designation_id', 'base_salary', 'hourly_rate', 'salary_type', 'reveal_salary',
  // The legacy role column still grants admin on the pre-designation path.
  'role',
])

/** Keep only the permitted columns. */
export function pickEmployeeFields(form: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(form)) {
    if (PERMITTED_EMPLOYEE_FIELDS.has(k)) out[k] = v
  }
  return out
}

/**
 * Check a batch of employee writes made by `actorId`. Returns an error message,
 * or null when the writes are allowed.
 *
 * - Any compensation/designation/role column needs an admin.
 * - Changing an existing admin's row needs an admin.
 * - Nobody changes their own designation.
 */
export async function checkEmployeeWrites(
  actorId: string,
  writes: { id?: string; fields: Record<string, unknown> }[],
): Promise<string | null> {
  let needsAdmin = writes.some(w => Object.keys(w.fields).some(k => PRIVILEGE_ESCALATING_FIELDS.has(k)))

  const ids = writes.map(w => w.id).filter((id): id is string => !!id)
  if (ids.length) {
    const { data, error } = await createAdminClient()
      .from('employees')
      .select('id, designation_id, designation:designation_id ( is_admin )')
      .in('id', ids)
    if (error) return 'Could not check these employees. Try again.'
    const byId = new Map((data ?? []).map(r => [r.id as string, r]))
    for (const w of writes) {
      if (!w.id) continue
      const row = byId.get(w.id)
      if (!row) continue
      const d = Array.isArray(row.designation) ? row.designation[0] : row.designation
      if ((d as { is_admin?: boolean | null } | null | undefined)?.is_admin === true) needsAdmin = true
      if (
        w.id === actorId &&
        w.fields.designation_id !== undefined &&
        (w.fields.designation_id ?? null) !== (row.designation_id ?? null)
      ) {
        return 'Cannot change your own designation'
      }
    }
  }

  if (needsAdmin) {
    const adminCheck = await requireAdmin()
    if (!adminCheck.ok) return 'Only admins can set designations or compensation, or change an admin’s account.'
  }
  return null
}
