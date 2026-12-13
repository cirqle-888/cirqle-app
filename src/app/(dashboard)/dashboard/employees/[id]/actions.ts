'use server'

import { createTypedAdminClient } from '@/lib/supabase/server'
import { loadCurrentUser, hasPermission } from '@/lib/permissions/check'
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'
import { revalidatePath } from 'next/cache'

/** What the agreement form may write. Anything else in the payload is ignored. */
export type CommissionAgreementInput = {
  employee_id: string
  client_id?: string | null
  service_id?: string | null
  agreement_type: string
  agreement_value: number | string
  currency?: string | null
  effective_from: string
  effective_to?: string | null
  notes?: string | null
  is_active?: boolean
}

type Result = { success: true; data?: unknown } | { success: false; error: string }

export async function saveCommissionAgreement(
  // Partial: every field is checked here, not trusted from the browser.
  payload: Partial<CommissionAgreementInput> & { employee_id: string },
  editingId?: string | null,
): Promise<Result> {
  const user = await loadCurrentUser()
  // Every refusal is returned, not thrown: production hides a thrown message from the browser.
  if (user?.isViewAs) return { success: false, error: PREVIEW_READ_ONLY }
  if (!user || !hasPermission(user, 'employees.manage_agreements')) {
    return { success: false, error: 'Unauthorized to manage agreements' }
  }

  const value = Number(payload?.agreement_value)
  if (!payload?.employee_id) return { success: false, error: 'Employee is missing.' }
  if (!payload.agreement_type) return { success: false, error: 'Choose an agreement type.' }
  if (!Number.isFinite(value) || value < 0) return { success: false, error: 'Enter a valid agreement value.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.effective_from ?? '')) return { success: false, error: 'Pick a start date.' }

  const effectiveFrom = payload.effective_from as string
  const row = {
    employee_id: payload.employee_id,
    client_id: payload.client_id || null,
    service_id: payload.service_id || null,
    agreement_type: payload.agreement_type,
    agreement_value: value,
    ...(payload.currency ? { currency: payload.currency } : {}),
    effective_from: effectiveFrom,
    effective_to: payload.effective_to || null,
    notes: payload.notes ?? null,
    is_active: payload.is_active !== false,
  }

  const supabase = createTypedAdminClient()

  // Only an admin may change an admin's commission terms — the same rule as
  // the other employee-account actions.
  const { data: target } = await supabase.from('employees')
    .select('id, designation:designation_id ( is_admin )').eq('id', row.employee_id).maybeSingle()
  if (!target) return { success: false, error: 'Employee not found.' }
  const desig = Array.isArray(target.designation) ? target.designation[0] : target.designation
  if ((desig as { is_admin?: boolean | null } | null | undefined)?.is_admin === true && !user.isAdmin) {
    return { success: false, error: 'Only an admin can change an admin’s agreements.' }
  }

  if (editingId) {
    // The agreement must belong to this employee: an id from someone else's
    // page cannot be rewritten through this one.
    const { data: updated, error } = await supabase
      .from('employee_commission_agreements')
      .update(row)
      .eq('id', editingId)
      .eq('employee_id', row.employee_id)
      .select('id')
    if (error) return { success: false, error: error.message }
    if (!updated?.length) return { success: false, error: 'Agreement not found for this employee.' }
    revalidatePath(`/dashboard/employees/${row.employee_id}`)
    return { success: true }
  }

  const { data, error } = await supabase
    .from('employee_commission_agreements')
    .insert(row)
    .select()
    .single()
  if (error) return { success: false, error: error.message }
  revalidatePath(`/dashboard/employees/${row.employee_id}`)
  return { success: true, data }
}
