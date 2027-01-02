'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCurrentUser } from '@/lib/permissions/check'
import { PREVIEW_READ_ONLY } from '@/lib/permissions/preview'
import { round2 } from '@/lib/calculations/currency'
import { creditCaps, missingTable, readEmployeeCredit } from '@/lib/employees/credit'
import { creditEntryRefusal, summarizeEmployeeCredit, type CreditKind } from '@/lib/finance/employee-credit'

export type AddCreditInput = {
  employeeId: string
  /** The four a person adds by hand. Drawings and salary conversions stay on Payroll → Credits → Settle. */
  kind: Extract<CreditKind, 'given' | 'returned' | 'paid_for_company' | 'paid_back'>
  amount: number
  date: string
  notes?: string | null
}

type Result = { ok: true } | { ok: false; error: string }

const ADDABLE = ['given', 'returned', 'paid_for_company', 'paid_back'] as const

export async function addEmployeeCreditLine(input: AddCreditInput): Promise<Result> {
  const user = await loadCurrentUser().catch(() => null)
  if (user?.isViewAs) return { ok: false, error: PREVIEW_READ_ONLY }
  if (!creditCaps(user).canAdd) return { ok: false, error: 'You do not have permission to add credit entries.' }

  if (!input?.employeeId) return { ok: false, error: 'Choose the employee.' }
  if (!(ADDABLE as readonly string[]).includes(input.kind)) return { ok: false, error: 'Choose what kind of credit this is.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? '')) return { ok: false, error: 'Pick a date.' }
  const amount = round2(Number(input.amount))
  const notes = (input.notes ?? '').trim().slice(0, 500) || null

  const admin = createAdminClient()
  const { data: emp, error: empErr } = await admin.from('employees').select('id').eq('id', input.employeeId).maybeSingle()
  if (empErr) return { ok: false, error: 'The employee could not be read. Try again.' }
  if (!emp) return { ok: false, error: 'Employee not found.' }

  // Check against what is open now, so a pay-back or a return cannot go past it.
  const read = await readEmployeeCredit(admin, input.employeeId)
  if (read.error) return { ok: false, error: `${read.error} Nothing was saved. Try again.` }
  const s = summarizeEmployeeCredit(read.lines)[0]
  const bad = creditEntryRefusal(input.kind, amount, { tookOpenInr: s?.tookOpenInr ?? 0, gaveOpenInr: s?.gaveOpenInr ?? 0 })
  if (bad) return { ok: false, error: bad }

  if (input.kind === 'given' || input.kind === 'returned') {
    const { error } = await admin.from('credit_ledger').insert({
      entity_type: 'employee', entity_id: input.employeeId, credit_type: input.kind,
      amount, credit_date: input.date, notes,
    })
    if (error) return { ok: false, error: `Not saved: ${error.message}` }
  } else {
    const { error } = await admin.from('employee_paid_for_company').insert({
      employee_id: input.employeeId, entry_type: input.kind, amount, entry_date: input.date, notes,
      created_by: user!.employeeId || null,
    })
    if (missingTable(error)) {
      return { ok: false, error: 'This needs a one-time database update first (migration 20270102150000_employee_paid_for_company.sql). Nothing was saved.' }
    }
    if (error) return { ok: false, error: `Not saved: ${error.message}` }
  }

  revalidatePath('/dashboard/employees/credit')
  revalidatePath(`/dashboard/employees/${input.employeeId}`)
  revalidatePath('/dashboard/payroll')
  return { ok: true }
}
