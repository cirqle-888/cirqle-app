import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrentUser } from '@/lib/permissions/check'
import { round2 } from '@/lib/calculations/currency'
import { loadPendingAdvances } from '@/lib/payroll/advance-recovery'
import { isGaveKind, isTookKind, signOf, type CreditLine } from '@/lib/finance/employee-credit'

type Admin = Pick<SupabaseClient, 'from'>
type DbError = { code?: string; message?: string } | null

/** Who may see everyone's credit, and who may add lines. */
export function creditCaps(user: Pick<CurrentUser, 'isAdmin' | 'permissions' | 'isViewAs'> | null) {
  const has = (k: string) => !!user && (user.isAdmin || user.permissions.has(k))
  return {
    seesEveryone: has('payroll.view') && has('payroll.view_amounts'),
    canAdd: !!user && !user.isViewAs && has('payroll.edit'),
  }
}

export function missingTable(e: DbError | undefined): boolean {
  return !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message ?? ''))
}

export interface CreditRead {
  lines: CreditLine[]
  /**
   * Credit given (less settled) with no employee recorded on it. In nobody's
   * statement, so it is reported on its own: a list that dropped it in silence
   * would not add up to HR & Payroll → Credits. Only read for everybody.
   */
  unattributedInr: number
  /** The "gave to company" table is not on this database yet (migration not run). */
  gaveNotSetUp: boolean
  error: string | null
}

const PAGE = 1000
type Row = Record<string, unknown>
async function readAll(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: DbError }>,
): Promise<{ rows: Row[]; error: DbError }> {
  const rows: Row[] = []
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await build(start, start + PAGE - 1)
    if (error) return { rows: [], error }
    const page = (data ?? []) as Row[]
    rows.push(...page)
    if (page.length < PAGE) break
  }
  return { rows, error: null }
}

const failed = (error: string): CreditRead => ({ lines: [], unattributedInr: 0, gaveNotSetUp: false, error })

/**
 * Every open and settled credit line both ways, for one employee or
 * (employeeId null) everybody.
 *
 * `withNotes` false leaves the notes out: they were typed for the office (a
 * Cash Book credit copies its description here), so a person opening their own
 * profile gets dates and amounts only.
 *
 * A failed read is an error, never "nothing owed".
 */
export async function readEmployeeCredit(
  admin: Admin, employeeId: string | null, { withNotes = true }: { withNotes?: boolean } = {},
): Promise<CreditRead> {
  const note = (v: unknown) => (withNotes ? (v as string | null) ?? null : null)
  const [took, gave, advances] = await Promise.all([
    readAll((f, t) => {
      let q = admin.from('credit_ledger').select('id, entity_id, credit_type, amount, credit_date, notes')
      if (employeeId) q = q.eq('entity_id', employeeId)
      return q.order('id').range(f, t)
    }),
    readAll((f, t) => {
      let q = admin.from('employee_paid_for_company').select('id, employee_id, entry_type, amount, entry_date, notes')
      if (employeeId) q = q.eq('employee_id', employeeId)
      return q.order('id').range(f, t)
    }),
    loadPendingAdvances(admin, employeeId ? [employeeId] : undefined),
  ])
  if (took.error) return failed('Credit taken from the company could not be read.')
  if (!advances.ok) return failed('Salary advances could not be read.')
  const gaveNotSetUp = missingTable(gave.error)
  if (gave.error && !gaveNotSetUp) return failed('Money given to the company could not be read.')

  const lines: CreditLine[] = []
  let unattributed = 0
  for (const r of took.rows) {
    if (!isTookKind(r.credit_type)) continue
    const amountInr = Number(r.amount) || 0
    if (!r.entity_id) { unattributed += signOf(r.credit_type) * Math.abs(amountInr); continue }
    lines.push({ id: `cl:${r.id}`, employeeId: r.entity_id as string, kind: r.credit_type, amountInr, date: r.credit_date as string, notes: note(r.notes) })
  }
  for (const a of advances.pending) {
    if (!a.employee_id) continue
    lines.push({ id: `sa:${a.id}`, employeeId: a.employee_id, kind: 'salary_advance', amountInr: Number(a.amount) || 0, date: a.advance_date, notes: note(a.reason) })
  }
  for (const r of gave.rows) {
    if (!isGaveKind(r.entry_type)) continue
    lines.push({ id: `pc:${r.id}`, employeeId: r.employee_id as string, kind: r.entry_type, amountInr: Number(r.amount) || 0, date: r.entry_date as string, notes: note(r.notes) })
  }
  return { lines, unattributedInr: round2(unattributed), gaveNotSetUp, error: null }
}
