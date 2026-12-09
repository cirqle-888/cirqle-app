import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadOfficeIds } from '@/lib/units/membership'
import { loadAdminIds, loadDepartmentsByEmployee } from './access-load'
import { hiddenReaders, type ReceiptRule } from './receipts-hidden'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, 'public', any>

/** The admin's receipt rules. A database without the table yet has none. */
export async function loadReceiptRules(admin: Admin): Promise<ReceiptRule[]> {
  const { data, error } = await admin.from('chat_receipt_rules').select('subject_type, subject_id')
  if (error) return []
  return ((data ?? []) as { subject_type: 'department' | 'employee'; subject_id: string }[])
    .map(r => ({ subjectType: r.subject_type, subjectId: r.subject_id }))
}

/** Admins and the office team. */
export async function loadOfficeSide(admin: Admin): Promise<Set<string>> {
  const [admins, office] = await Promise.all([loadAdminIds(admin), loadOfficeIds(admin).catch(() => null)])
  return new Set([...admins, ...(office ?? [])])
}

/**
 * Whose seen / delivered / played marks this person may not see. One small
 * read when no rule exists (the usual case); the rest only when one does.
 */
export async function hiddenReadersFor(admin: Admin, viewerId: string): Promise<Set<string>> {
  const rules = await loadReceiptRules(admin)
  if (!rules.length) return new Set()
  const [officeSide, departments] = await Promise.all([loadOfficeSide(admin), loadDepartmentsByEmployee(admin)])
  return hiddenReaders({
    rules, viewerId, viewerIsAdmin: false, // admins are in officeSide, which always sees
    viewerDepartments: departments.get(viewerId) ?? new Set(), officeSide,
  })
}
