import 'server-only'
import type { CurrentUser } from '@/lib/permissions/check'
import type { CreditLine, CreditKind } from '@/lib/finance/employee-credit'
import { isCreditKind } from '@/lib/finance/employee-credit'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Admin = { from: (t: string) => any }

/** Who may see everyone's credit, and who may add lines. */
export function creditCaps(user: CurrentUser | null) {
  const has = (k: string) => !!user && (user.isAdmin || user.permissions.has(k))
  return {
    seesEveryone: has('payroll.view') && has('payroll.view_amounts'),
    canAdd: !!user && !user.isViewAs && has('payroll.edit'),
  }
}

export function missingTable(e: { code?: string; message?: string } | null | undefined): boolean {
  return !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message ?? ''))
}

export interface CreditRead {
  lines: CreditLine[]
  /** The "gave to company" table is not on this database yet (migration not run). */
  gaveNotSetUp: boolean
  error: string | null
}

const PAGE = 1000
async function readAll(build: (from: number, to: number) => any): Promise<{ rows: any[]; error: any }> {
  const rows: any[] = []
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await build(start, start + PAGE - 1)
    if (error) return { rows: [], error }
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) break
  }
  return { rows, error: null }
}

/**
 * Every credit line both ways, for one employee or (employeeId null) everybody.
 * Lines with no person (unattributed Cash Book credits) are left out: they
 * belong to nobody's statement, and the Payroll Credits tab already shows them.
 */
export async function readEmployeeCredit(admin: Admin, employeeId: string | null): Promise<CreditRead> {
  const took = await readAll((f, t) => {
    let q = admin.from('credit_ledger').select('id, entity_id, credit_type, amount, credit_date, notes').not('entity_id', 'is', null)
    if (employeeId) q = q.eq('entity_id', employeeId)
    return q.order('id').range(f, t)
  })
  if (took.error) return { lines: [], gaveNotSetUp: false, error: 'Credit taken from the company could not be read.' }

  const gave = await readAll((f, t) => {
    let q = admin.from('employee_paid_for_company').select('id, employee_id, entry_type, amount, entry_date, notes')
    if (employeeId) q = q.eq('employee_id', employeeId)
    return q.order('id').range(f, t)
  })
  const gaveNotSetUp = missingTable(gave.error)
  if (gave.error && !gaveNotSetUp) return { lines: [], gaveNotSetUp: false, error: 'Money given to the company could not be read.' }

  const lines: CreditLine[] = [
    ...took.rows.filter(r => isCreditKind(r.credit_type)).map(r => ({
      id: `cl:${r.id}`, employeeId: r.entity_id as string, kind: r.credit_type as CreditKind,
      amountInr: Number(r.amount) || 0, date: r.credit_date as string, notes: (r.notes as string) ?? null,
    })),
    ...gave.rows.filter(r => isCreditKind(r.entry_type)).map(r => ({
      id: `pc:${r.id}`, employeeId: r.employee_id as string, kind: r.entry_type as CreditKind,
      amountInr: Number(r.amount) || 0, date: r.entry_date as string, notes: (r.notes as string) ?? null,
    })),
  ]
  return { lines, gaveNotSetUp, error: null }
}
