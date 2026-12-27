/**
 * Which salary advances a payslip's "advance deduction" recovers.
 *
 * Saving a payslip with any advance deduction used to mark EVERY pending
 * advance of that employee repaid, whatever the amount: ₹2,000 taken off
 * against a ₹10,000 advance closed the whole ₹10,000, and the other ₹8,000
 * was never asked for again. Nobody read the answer of that write either, so
 * when it failed the advance stayed pending and came off the next payslip a
 * second time.
 *
 * Now the deduction is set against the pending advances oldest first. An
 * advance it covers is repaid. Where it runs out part-way through one, only
 * that part is recovered and the balance stays pending for a later payslip.
 *
 * `salary_advances` has no "recovered so far" column, so a part-recovered
 * advance is kept as two rows that add up to the original: the advance itself,
 * reduced to the balance and still pending, and a repaid row for the part that
 * was recovered. A note on each says where it came from (without amounts).
 *
 * Order of the writes (there is no transaction to lean on):
 *   1. loadAdvanceRecovery   read the pending advances and plan; writes nothing
 *   2. applyAdvanceRecovery  updates only; takes its own updates back if one fails
 *   3. the caller saves the payslip; if that fails, undoAdvanceRecovery
 *   4. recordPartRecoveries  the repaid rows for the parts, once the payslip exists
 * A failure before step 3 leaves nothing saved. No step deletes a row.
 *
 * The advances go first on purpose. If the request dies between steps 2 and 3,
 * an advance reads as recovered with no payslip behind it, which shows on the
 * Advances tab; the other order would leave it pending under a payslip that
 * already took it off, and the next payslip would take it off the employee a
 * second time.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

type Db = Pick<SupabaseClient, 'from'>

export interface PendingAdvance {
  id: string
  employee_id: string
  amount: number
  advance_date: string
  created_at?: string | null
  reason?: string | null
  notes?: string | null
  repayment_type?: string | null
}

export interface AdvanceRecoveryPlan {
  /** Advances the deduction covers in full. */
  repaid: PendingAdvance[]
  /** The one advance it covers only in part. */
  part: { advance: PendingAdvance; recovered: number; balance: number } | null
  /** Deducted beyond every pending advance: there was nothing to set it against. */
  unmatched: number
}

/** One employee's deduction and what it recovers. */
export interface EmployeeRecovery extends AdvanceRecoveryPlan {
  employeeId: string
  deducted: number
  /** The payslip(s) the deduction is on, for the notes: "Dec 2026". */
  label: string
}

const paise = (v: unknown) => Math.round((Number(v) || 0) * 100)
const rupees = (p: number) => p / 100
export const inr = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "Dec 2026": the payslip a deduction is on, for the note left on an advance. */
export const payslipLabel = (month: number, year: number) => `${SHORT_MONTHS[month - 1] ?? `Month ${month}`} ${year}`

/** Pure: set `deducted` against the pending advances, oldest first. */
export function planAdvanceRecovery(pending: PendingAdvance[], deducted: number): AdvanceRecoveryPlan {
  const plan: AdvanceRecoveryPlan = { repaid: [], part: null, unmatched: 0 }
  let left = paise(deducted)
  if (left <= 0) return plan

  const oldestFirst = [...pending].sort((a, b) =>
    String(a.advance_date).localeCompare(String(b.advance_date))
    || String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
    || a.id.localeCompare(b.id))

  for (const advance of oldestFirst) {
    if (left <= 0) break
    const amount = paise(advance.amount)
    if (amount <= left) {
      plan.repaid.push(advance)
      left -= Math.max(0, amount)
    } else {
      plan.part = { advance, recovered: rupees(left), balance: rupees(amount - left) }
      left = 0
    }
  }
  plan.unmatched = rupees(left)
  return plan
}

const ADVANCE_COLS = 'id, employee_id, amount, advance_date, created_at, reason, notes, repayment_type'
/** PostgREST answers with at most this many rows; a longer list would be cut short without a word. */
const PAGE = 1000

/**
 * The pending advances of these employees, or every pending advance when none
 * are named. Writes nothing. A failed read is an error, never "none pending".
 */
export async function loadPendingAdvances(
  db: Db,
  employeeIds?: string[],
): Promise<{ ok: true; pending: PendingAdvance[] } | { ok: false; error: string }> {
  let query = db.from('salary_advances').select(ADVANCE_COLS).eq('status', 'pending')
  if (employeeIds) query = query.in('employee_id', employeeIds)
  const { data, error } = await query
  if (error) return { ok: false, error: error.message }
  const pending = (data ?? []) as PendingAdvance[]
  if (pending.length >= PAGE) return { ok: false, error: 'Too many pending advances to read in one go.' }
  return { ok: true, pending }
}

/** What these advances come to, in rupees. */
export function pendingTotal(pending: PendingAdvance[]): number {
  return rupees(pending.reduce((sum, a) => sum + Math.max(0, paise(a.amount)), 0))
}

/** One employee's deduction, set against the advances in `pending` that are theirs. */
export function recoveryFor(employeeId: string, pending: PendingAdvance[], deducted: number, label: string): EmployeeRecovery {
  return {
    employeeId, deducted, label,
    ...planAdvanceRecovery(pending.filter(a => a.employee_id === employeeId), deducted),
  }
}

/**
 * Read the pending advances of the employees who have a deduction and plan
 * what each deduction recovers. Writes nothing. Several deductions for one
 * employee (payslips for two months saved together) are planned as one.
 */
export async function loadAdvanceRecovery(
  db: Db,
  deductions: { employeeId: string; deducted: number; label: string }[],
): Promise<{ ok: true; recoveries: EmployeeRecovery[] } | { ok: false; error: string }> {
  const byEmployee = new Map<string, { deducted: number; labels: string[] }>()
  for (const d of deductions) {
    if (paise(d.deducted) <= 0) continue
    const e = byEmployee.get(d.employeeId) ?? { deducted: 0, labels: [] }
    e.deducted = rupees(paise(e.deducted) + paise(d.deducted))
    if (!e.labels.includes(d.label)) e.labels.push(d.label)
    byEmployee.set(d.employeeId, e)
  }
  if (byEmployee.size === 0) return { ok: true, recoveries: [] }

  const read = await loadPendingAdvances(db, [...byEmployee.keys()])
  if (!read.ok) return read

  return {
    ok: true,
    recoveries: [...byEmployee].map(([employeeId, e]) => recoveryFor(employeeId, read.pending, e.deducted, e.labels.join(' and '))),
  }
}

const withNote = (existing: string | null | undefined, note: string) => existing ? `${existing}\n${note}` : note

// The notes carry no amounts on purpose: an advance's amount is hidden from
// people who may not see pay (permissions/strip), and its notes are not.

/** The note left on an advance whose balance stays pending. */
export function balanceNote(r: EmployeeRecovery): string {
  return `Part of this advance was recovered from the ${r.label} payslip. The amount shown is what is still to recover.`
}

/** The note on the repaid row that records the part recovered. */
export function partNote(r: EmployeeRecovery): string {
  return `Part of the advance of ${r.part!.advance.advance_date}, recovered from the ${r.label} payslip.`
}

/**
 * Mark the covered advances repaid and reduce a part-recovered one to its
 * balance. Updates only, each one checked: an advance that is no longer as it
 * was read (someone else settled or changed it meanwhile) stops the whole
 * thing, and what was already updated here is put back.
 */
export async function applyAdvanceRecovery(db: Db, recoveries: EmployeeRecovery[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const done: EmployeeRecovery[] = []
  const fail = async (why: string) => {
    const undo = await undoAdvanceRecovery(db, done)
    return { ok: false as const, error: undo ? `${why} ${undo}` : why }
  }
  const CHANGED = 'The pending advances changed while this was being saved. Reload the page and try again.'

  for (const r of recoveries) {
    const step: EmployeeRecovery = { ...r, repaid: [], part: null }
    done.push(step)

    const ids = r.repaid.map(a => a.id)
    if (ids.length) {
      const { data, error } = await db.from('salary_advances')
        .update({ status: 'repaid' }).in('id', ids).eq('status', 'pending').select('id')
      const changed = new Set(((data ?? []) as { id: string }[]).map(x => x.id))
      step.repaid = r.repaid.filter(a => changed.has(a.id))
      if (error) return fail(`The advance could not be marked as recovered (${error.message}).`)
      if (changed.size !== ids.length) return fail(CHANGED)
    }

    if (r.part) {
      const { advance, balance } = r.part
      const { data, error } = await db.from('salary_advances')
        .update({ amount: balance, notes: withNote(advance.notes, balanceNote(r)) })
        .eq('id', advance.id).eq('status', 'pending').eq('amount', advance.amount).select('id')
      if (error) return fail(`The advance could not be updated (${error.message}).`)
      if (!data?.length) return fail(CHANGED)
      step.part = r.part
    }
  }
  return { ok: true }
}

/**
 * Put back what applyAdvanceRecovery changed, for when the payslip itself did
 * not save. Returns null when everything is back, or what could not be undone.
 */
export async function undoAdvanceRecovery(db: Db, recoveries: EmployeeRecovery[]): Promise<string | null> {
  const stuck: string[] = []
  for (const r of recoveries) {
    const ids = r.repaid.map(a => a.id)
    if (ids.length) {
      const { error } = await db.from('salary_advances').update({ status: 'pending' }).in('id', ids)
      if (error) stuck.push(`${ids.length} advance${ids.length === 1 ? '' : 's'} still marked repaid`)
    }
    if (r.part) {
      const { advance } = r.part
      const { error } = await db.from('salary_advances')
        .update({ amount: advance.amount, notes: advance.notes ?? null }).eq('id', advance.id)
      if (error) stuck.push(`the ${inr(Number(advance.amount))} advance of ${advance.advance_date} still reduced to ${inr(r.part.balance)}`)
    }
  }
  return stuck.length ? `The advances could not be put back as they were: ${stuck.join('; ')}.` : null
}

/**
 * The repaid row for each part recovered, written once the payslip exists.
 * With the reduced advance it adds up to the original amount.
 */
export async function recordPartRecoveries(
  db: Db,
  recoveries: EmployeeRecovery[],
): Promise<{ rows: Record<string, unknown>[]; error: string | null }> {
  const rows = recoveries.filter(r => r.part).map(r => ({
    employee_id: r.employeeId,
    amount: r.part!.recovered,
    advance_date: r.part!.advance.advance_date,
    reason: r.part!.advance.reason ?? null,
    repayment_type: r.part!.advance.repayment_type ?? null,
    notes: partNote(r),
    status: 'repaid',
  }))
  if (!rows.length) return { rows: [], error: null }
  const { data, error } = await db.from('salary_advances').insert(rows).select('*, employee:employees(id, cqid)')
  return { rows: (data ?? []) as Record<string, unknown>[], error: error ? error.message : null }
}

/** What the payroll screen needs to bring its list of advances up to date. */
export interface AdvanceChanges {
  repaidIds: string[]
  reduced: { id: string; amount: number; notes: string }[]
  added: Record<string, unknown>[]
}

export function advanceChanges(recoveries: EmployeeRecovery[], added: Record<string, unknown>[]): AdvanceChanges {
  return {
    repaidIds: recoveries.flatMap(r => r.repaid.map(a => a.id)),
    reduced: recoveries.filter(r => r.part).map(r => ({
      id: r.part!.advance.id, amount: r.part!.balance, notes: withNote(r.part!.advance.notes, balanceNote(r)),
    })),
    added,
  }
}
