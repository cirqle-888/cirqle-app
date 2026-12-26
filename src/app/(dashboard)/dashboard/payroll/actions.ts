'use server'

/**
 * Payroll server actions — all financial mutations go through here.
 *
 * Every function enforces permission via src/lib/auth/enforce.ts before
 * touching the database. The anon client RLS is wide-open, so this
 * server-layer check is the authoritative gate.
 *
 * Permission requirements:
 *   payroll.edit      → create/delete payroll records, advances, credits
 *   payroll.mark_paid → mark paid / revert to pending (workflow transition)
 *   payroll.edit      → toggle reveal_salary
 */

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { requirePermission } from '@/lib/permissions/check'
import { PERMS } from '@/lib/permissions/keys'
import { logActivity } from '@/lib/activity/log'
import {
  buildCreditLedger, readCreditMovements, settlementRefusal, creditLineRefusal, creditReturnRefusal, type CreditBalance,
} from '@/lib/finance/credit-ledger'
import { computeMonthlyCommissions } from '@/lib/payroll/compute'
import {
  settleAdjustments, unsettleAdjustments, loadAdjustmentPlacement, pickAdjustmentTarget,
  carryForwardShortfall, dropCarryForward,
} from '@/lib/payroll/adjustments'
import { computeMonthlyOwnership } from '@/lib/ownership/engine'
import { retryWithoutScope, withoutScope } from '@/lib/finance/classify'
import { cashbookLockError } from '@/lib/cashbook/lock'
import { todayISO } from '@/lib/utils/local-date'
import { closedPaidDate } from '@/lib/payroll/close'
import { createHold, releaseHold, holdRefusal } from '@/lib/payroll/holds'
import { payrollRowNet, payrollRowRawNet, advanceRoom } from '@/lib/payroll/net'
import {
  loadAdvanceRecovery, applyAdvanceRecovery, undoAdvanceRecovery, recordPartRecoveries, advanceChanges, inr, payslipLabel,
  type AdvanceChanges, type EmployeeRecovery,
} from '@/lib/payroll/advance-recovery'

const REVALIDATE = '/dashboard/payroll'

interface ActionResult<T = void> {
  ok: boolean
  error?: string
  data?: T
  /** The action went through, but a side step did not. Shown to the person. */
  warning?: string
}

/**
 * A pending payslip's figures, worked out on the SERVER from the sources —
 * creative rewards from contribution scores, ownership from the month's
 * awards, the correction from loadAdjustmentPlacement. Mark Paid and Update
 * use this instead of numbers sent by the browser, which could be stale
 * (Aug 2026: CQID001 paid ₹2,085 ownership five hours after the award had
 * become ₹1,406).
 */
async function liveFigures(
  admin: ReturnType<typeof createAdminClient>,
  rec: { employee_id: string; month: number; year: number; base_salary: number | null; bonus: number | null; ownership_earned: number | null; advances_deducted: number | null; other_deductions: number | null },
): Promise<{ commission: number; ownership: number; adjustment: number; net: number; rawNet: number } | { error: string }> {
  const commissionRes = await computeMonthlyCommissions(admin, rec.month, rec.year)
  if (!commissionRes.ok) return { error: commissionRes.error }
  const ownershipBy = await computeMonthlyOwnership(admin, rec.month, rec.year)
  const placement = await loadAdjustmentPlacement(admin, [{ employeeId: rec.employee_id, month: rec.month, year: rec.year }])
  const commission = Math.round(commissionRes.commissionByEmployee[rec.employee_id] || 0)
  // null = ownership could not be computed: keep what is stored, never wipe it.
  const ownership = ownershipBy ? Math.round(ownershipBy[rec.employee_id] || 0) : Math.round(rec.ownership_earned || 0)
  const adjustment = placement.adjustmentFor(rec.employee_id, rec.month, rec.year)
  const parts = { commission, ownership, adjustment }
  return { commission, ownership, adjustment, net: payrollRowNet(rec, parts), rawNet: payrollRowRawNet(rec, parts) }
}

// ─── Refresh Payroll ──────────────────────────────────────────────────────────

export interface RefreshPayrollInput {
  id: string
  newCommission: number
  newNetSalary: number
}

export async function refreshPayrollRecord(
  input: RefreshPayrollInput,
): Promise<ActionResult<{ row: any }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  // Fetch the existing record (with employee for the audit log).
  const { data: record, error: fetchErr } = await admin
    .from('payroll')
    .select('*, employee:employees(id, cqid)')
    .eq('id', input.id)
    .single()

  if (fetchErr || !record) return { ok: false, error: fetchErr?.message || 'Payroll record not found' }
  // Paid records are immutable — never refresh them.
  if (record.status === 'paid') return { ok: false, error: 'Cannot refresh a paid payroll record' }

  const oldComm = record.commission_earned || 0
  const oldNet  = record.net_salary || 0

  // The browser's numbers are only a hint; the payslip gets what the server
  // works out from the sources — ownership and correction included, which the
  // old version never refreshed.
  const live = await liveFigures(admin, record)
  if ('error' in live) return { ok: false, error: live.error }

  // Tolerance check — ignore sub-rupee float noise so we don't write a no-op.
  if (Math.round(oldComm) === live.commission && Math.round(oldNet) === Math.round(live.net)
    && Math.round(record.ownership_earned || 0) === live.ownership
    && Math.round(record.adjustment_earned || 0) === live.adjustment) {
    return { ok: true, data: { row: record } } // Already in sync
  }

  const { data, error } = await admin
    .from('payroll')
    .update({
      commission_earned: live.commission,
      ownership_earned:  live.ownership,
      adjustment_earned: live.adjustment,
      net_salary:        live.net,
    })
    .eq('id', input.id)
    .select('*, employee:employees(id, cqid)')
    .single()

  if (error) return { ok: false, error: error.message }

  // Audit via the activity log (NOT the user-editable notes field).
  void logActivity({
    actorId:    guard.employeeId,
    subjectId:  record.employee_id,
    entityType: 'payroll',
    entityId:   input.id,
    action:     'payroll_refreshed',
    detail: {
      cqid:           record.employee?.cqid ?? null,
      month:          record.month,
      year:           record.year,
      prevCommission: oldComm,
      newCommission:  live.commission,
      prevNet:        oldNet,
      newNet:         live.net,
    },
  })

  revalidatePath(REVALIDATE)
  return { ok: true, data: { row: data } }
}

// ─── Auto-Recalculate Payroll for Month ──────────────────────────────────────

export interface RecalculateMonthInput {
  month: number
  year: number
  source?: 'task_edit' | 'contribution_edit' | 'csv_contribution_import' | 'csv_task_import' | 'manual_refresh'
}

export async function recalculatePayrollForMonth(
  input: RecalculateMonthInput,
): Promise<ActionResult<{ updated: number; checked: number; updates: any[] }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()

  // Commission per employee for this month — shared with the payroll-draft
  // cron (src/lib/payroll/compute.ts) so both paths use identical math.
  const commissionRes = await computeMonthlyCommissions(admin, input.month, input.year)
  if (!commissionRes.ok) return { ok: false, error: commissionRes.error }
  const { commissionByEmployee } = commissionRes

  // Unsettled prior-period adjustments (corrections owed for already-closed
  // months — see src/lib/payroll/adjustments.ts). They ride along in this
  // month's net without ever reopening the month they came from.
  // Outstanding corrections go on ONE payslip per employee (see
  // pickAdjustmentTarget) — every other pending payslip carries 0.
  const placement = await loadAdjustmentPlacement(admin)

  // Ownership rewards for this month (revenue share, profit share, incentives,
  // bonuses). NULL means "could not compute" — distinct from "computed as
  // zero", so a transient failure leaves stored amounts alone instead of
  // wiping someone's reward.
  const ownershipByEmployee = await computeMonthlyOwnership(admin, input.month, input.year)

  // Get all pending payroll for this month with employee info
  const { data: payroll, error: payrollErr } = await admin
    .from('payroll')
    .select('id, employee_id, base_salary, commission_earned, bonus, adjustment_earned, ownership_earned, advances_deducted, other_deductions, employee:employees(id, cqid)')
    .eq('month', input.month)
    .eq('year', input.year)
    .eq('status', 'pending')

  if (payrollErr) return { ok: false, error: payrollErr.message }
  if (!payroll || payroll.length === 0) {
    return { ok: true, data: { updated: 0, checked: 0, updates: [] } }
  }

  // Track all updates for logging
  const updates: any[] = []

  // Update each pending payroll record with recalculated commission
  let updated = 0
  for (const record of payroll) {
    // Round commission to the rupee — IDENTICAL to the payroll client's
    // monthCommissions (Math.round) so auto-sync and the manual per-record
    // refresh produce the same stored value (no flip-flopping).
    const newCommission = Math.round(commissionByEmployee[record.employee_id] || 0)
    const oldCommission = record.commission_earned || 0
    const newAdjustment = placement.adjustmentFor(record.employee_id, input.month, input.year)
    const oldAdjustment = (record as { adjustment_earned?: number }).adjustment_earned || 0
    const oldOwnership = (record as { ownership_earned?: number }).ownership_earned || 0
    const newOwnership = ownershipByEmployee
      ? Math.round(ownershipByEmployee[record.employee_id] || 0)
      : oldOwnership                                  // compute failed — keep what is stored

    // Skip only when EVERY component is unchanged (≥ ₹1 difference to write).
    if (Math.round(oldCommission) === newCommission
      && Math.round(oldAdjustment) === newAdjustment
      && Math.round(oldOwnership) === newOwnership) continue

    const oldNetSalary = payrollRowNet(record)
    const newNetSalary = payrollRowNet(record, { commission: newCommission, adjustment: newAdjustment, ownership: newOwnership })

    const { error: updateErr } = await admin
      .from('payroll')
      .update({
        commission_earned: newCommission,
        adjustment_earned: newAdjustment,
        ownership_earned: newOwnership,
        net_salary: newNetSalary,
      })
      .eq('id', record.id)

    if (!updateErr) {
      updated++
      updates.push({
        payrollId: record.id,
        employeeId: record.employee_id,
        cqid: (record.employee as any)?.cqid,
        oldCommission,
        newCommission,
        oldAdjustment,
        newAdjustment,
        oldOwnership,
        newOwnership,
        oldNetSalary,
        newNetSalary,
        commissionDiff: newCommission - oldCommission,
        netSalaryDiff: newNetSalary - oldNetSalary,
      })
    }
  }

  // Log activity with detailed changes
  if (updated > 0) {
    void logActivity({
      actorId:    guard.employeeId,
      entityType: 'payroll',
      action:     'auto_recalculated',
      detail: {
        month: input.month,
        year: input.year,
        recordsUpdated: updated,
        source: input.source || 'unknown',
        changes: updates,
      },
    })
  }

  revalidatePath(REVALIDATE)
  return { ok: true, data: { updated, checked: payroll.length, updates } }
}

// ─── Batch Recalculate Payroll for Multiple Months ────────────────────────────

export interface RecalculateMonthsInput {
  months: { month: number; year: number }[]
  source?: RecalculateMonthInput['source']
}

export async function recalculatePayrollForMonths(
  input: RecalculateMonthsInput,
): Promise<ActionResult<{ totalUpdated: number; monthResults: any[] }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const monthResults: any[] = []
  let totalUpdated = 0

  // Deduplicate months — so importing many tasks from the same month only
  // recalculates that month's payroll ONCE (requirement #5).
  const uniqueMonths = Array.from(
    new Map(input.months.map(m => [`${m.year}-${m.month}`, m])).values()
  )

  for (const monthInput of uniqueMonths) {
    const result = await recalculatePayrollForMonth({
      ...monthInput,
      source: input.source,
    })
    if (result.ok && result.data) {
      totalUpdated += result.data.updated
      monthResults.push({
        month: monthInput.month,
        year: monthInput.year,
        updated: result.data.updated,
        updates: result.data.updates,
      })
    }
  }

  return { ok: true, data: { totalUpdated, monthResults } }
}

// ─── Bulk Generate ────────────────────────────────────────────────────────────

export interface PayrollInsertRow {
  employee_id: string
  month: number
  year: number
  base_salary: number
  commission_earned: number
  advances_deducted: number
  other_deductions: number
  net_salary: number
  status: 'pending'
}

/**
 * A new payslip carries this month's ownership awards and any unsettled
 * prior-period adjustments from the start — the same figures Recalculate
 * writes. Without this they stayed at 0 until something else recalculated
 * the month, so a payslip created and paid straight away lost them.
 * Best-effort: on failure the rows are returned as inserted.
 */
async function withComputedExtras<T extends {
  id: string; employee_id: string; month: number; year: number
  base_salary?: number | null; commission_earned?: number | null; bonus?: number | null
  advances_deducted?: number | null; other_deductions?: number | null
}>(admin: ReturnType<typeof createAdminClient>, rows: T[]): Promise<T[]> {
  try {
    // Corrections go on one payslip per employee, even when several months
    // are generated at once.
    const placement = await loadAdjustmentPlacement(admin,
      rows.map(r => ({ employeeId: r.employee_id, month: r.month, year: r.year })))
    const ownershipByMonth = new Map<string, Record<string, number> | null>()
    const out: T[] = []
    for (const row of rows) {
      const key = `${row.year}-${row.month}`
      if (!ownershipByMonth.has(key)) ownershipByMonth.set(key, await computeMonthlyOwnership(admin, row.month, row.year))
      const ownership = Math.round(ownershipByMonth.get(key)?.[row.employee_id] || 0)
      const adjustment = placement.adjustmentFor(row.employee_id, row.month, row.year)
      if (!ownership && !adjustment) { out.push(row); continue }
      const net = payrollRowNet(row, { ownership, adjustment })
      const patch = { ownership_earned: ownership, adjustment_earned: adjustment, net_salary: net }
      const { error } = await admin.from('payroll').update(patch).eq('id', row.id)
      out.push(error ? row : { ...row, ...patch })
    }
    return out
  } catch {
    return rows
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Generate fills each advance deduction in from the pending advances the page
 * knows of. More than is pending now means the page is out of date (an advance
 * was recovered from another tab or by someone else), and saving would take
 * the same advance off twice.
 */
async function staleAdvancesError(admin: ReturnType<typeof createAdminClient>, over: EmployeeRecovery[]): Promise<string> {
  const { data } = await admin.from('employees').select('id, cqid').in('id', over.map(r => r.employeeId))
  const cqid = new Map(((data ?? []) as { id: string; cqid: string | null }[]).map(e => [e.id, e.cqid]))
  const who = over
    .map(r => `${cqid.get(r.employeeId) || 'an employee'} (${inr(r.deducted)} to deduct, ${inr(round2(r.deducted - r.unmatched))} pending)`)
    .join('; ')
  return `Payroll was not generated: the pending advances are no longer what this page shows for ${who}. Reload the page and generate again.`
}

/**
 * A payslip cannot take off more advance than it pays before it (advanceRoom).
 * The net stops at 0, so the part above that was never taken from the
 * employee, yet the advance was closed in full. null when the deduction fits.
 */
function overRoom(r: { base_salary: number; commission_earned: number; other_deductions: number; advances_deducted: number }): { deducted: number; room: number } | null {
  const room = advanceRoom({ base: r.base_salary, commission: r.commission_earned, other: r.other_deductions })
  const deducted = Number(r.advances_deducted) || 0
  return Math.round(deducted * 100) > Math.round(room * 100) ? { deducted, room } : null
}

/** The payslip saved; the repaid line for a part recovered did not. */
const partLineWarning = (why: string) =>
  `Saved, and the advance now shows the balance still to recover. But the line that records the part recovered could not be written (${why}). Nothing needs to be repeated.`

export async function bulkGeneratePayroll(
  records: PayrollInsertRow[],
): Promise<ActionResult<{ rows: any[]; advances?: AdvanceChanges }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!records.length) return { ok: false, error: 'No records to generate.' }
  if (records.some(r => !(Number(r.advances_deducted) >= 0))) return { ok: false, error: 'An advance deduction cannot be negative.' }
  // The page never sends more than a payslip pays; an older copy of it did.
  if (records.some(r => overRoom(r))) {
    return { ok: false, error: 'Payroll was not generated: an advance deduction is more than its payslip pays before it. Reload the page and generate again.' }
  }

  const admin = createAdminClient()

  // The advances first, and by updates only (lib/payroll/advance-recovery):
  // a deduction recovers the advances it covers, oldest first, and no more.
  // Nothing is saved unless the advances could be read and updated.
  const plan = await loadAdvanceRecovery(admin, records.map(r => ({
    employeeId: r.employee_id, deducted: r.advances_deducted, label: payslipLabel(r.month, r.year),
  })))
  if (!plan.ok) return { ok: false, error: `Payroll was not generated: the pending advances could not be read (${plan.error}).` }
  const over = plan.recoveries.filter(r => r.unmatched > 0)
  if (over.length) return { ok: false, error: await staleAdvancesError(admin, over) }
  const applied = await applyAdvanceRecovery(admin, plan.recoveries)
  if (!applied.ok) return { ok: false, error: `Payroll was not generated. ${applied.error}` }

  const { data: inserted, error } = await admin
    .from('payroll')
    .insert(records)
    .select('*, employee:employees(id, cqid)')
  if (error) {
    const undo = await undoAdvanceRecovery(admin, plan.recoveries)
    return { ok: false, error: undo ? `${error.message}. ${undo}` : error.message }
  }
  const data = await withComputedExtras(admin, inserted ?? [])
  const parts = await recordPartRecoveries(admin, plan.recoveries)

  revalidatePath(REVALIDATE)
  return {
    ok: true,
    data: { rows: data ?? [], advances: advanceChanges(plan.recoveries, parts.rows) },
    ...(parts.error ? { warning: partLineWarning(parts.error) } : {}),
  }
}

// ─── Single Payroll Record ────────────────────────────────────────────────────

export interface PayrollFormInput {
  employee_id: string
  month: number
  year: number
  base_salary: number
  commission_earned: number
  advances_deducted: number
  other_deductions: number
  net_salary: number
}

/** What a hand-typed deduction did to the advances, when it did not match them exactly. */
function recoveryNote(r: EmployeeRecovery): string | undefined {
  if (r.part) {
    const { advance, balance } = r.part
    return `Only part of the ${inr(Number(advance.amount))} advance of ${advance.advance_date} was recovered. ${inr(balance)} stays pending for a later payslip.`
  }
  if (r.unmatched > 0) {
    const pending = round2(r.deducted - r.unmatched)
    return pending > 0
      ? `${inr(r.deducted)} was deducted as advance, but only ${inr(pending)} of advances were pending, so ${inr(r.unmatched)} is not set against any advance.`
      : `${inr(r.deducted)} was deducted as advance, but this employee has no pending advance here, so no advance was marked as recovered.`
  }
  return undefined
}

export async function createPayrollRecord(
  input: PayrollFormInput,
): Promise<ActionResult<{ row: any; advances?: AdvanceChanges; note?: string }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!(Number(input.advances_deducted) >= 0)) return { ok: false, error: 'The advance deduction cannot be negative.' }
  const over = overRoom(input)
  if (over) {
    return {
      ok: false,
      error: over.room > 0
        ? `The payslip was not saved: the advance deduction (${inr(over.deducted)}) is more than this payslip pays before it (${inr(over.room)}). Deduct ${inr(over.room)} or less. The rest of the advance stays pending for a later payslip.`
        : 'The payslip was not saved: it pays nothing before advances, so no advance can be deducted from it. The advance stays pending for a later payslip.',
    }
  }

  const admin = createAdminClient()

  // The advances first, and by updates only (lib/payroll/advance-recovery).
  // A typed deduction smaller than what is pending recovers that much and
  // leaves the rest pending; one larger than what is pending is still allowed
  // (an advance that was never entered here), and the person is told.
  const plan = await loadAdvanceRecovery(admin, [{
    employeeId: input.employee_id, deducted: input.advances_deducted, label: payslipLabel(input.month, input.year),
  }])
  if (!plan.ok) return { ok: false, error: `The payslip was not saved: the pending advances could not be read (${plan.error}).` }
  const applied = await applyAdvanceRecovery(admin, plan.recoveries)
  if (!applied.ok) return { ok: false, error: `The payslip was not saved. ${applied.error}` }

  const { data: inserted, error } = await admin
    .from('payroll')
    .insert({ ...input, status: 'pending' })
    .select('*, employee:employees(id, cqid)')
    .single()
  if (error) {
    const undo = await undoAdvanceRecovery(admin, plan.recoveries)
    return { ok: false, error: undo ? `${error.message}. ${undo}` : error.message }
  }
  const [data] = await withComputedExtras(admin, [inserted])
  const parts = await recordPartRecoveries(admin, plan.recoveries)
  const note = plan.recoveries[0] ? recoveryNote(plan.recoveries[0]) : undefined

  revalidatePath(REVALIDATE)
  return {
    ok: true,
    data: { row: data, advances: advanceChanges(plan.recoveries, parts.rows), ...(note ? { note } : {}) },
    ...(parts.error ? { warning: partLineWarning(parts.error) } : {}),
  }
}

// ─── Mark Paid ────────────────────────────────────────────────────────────────

export interface MarkPaidInput {
  id: string
  employeeId: string
  employeeCqid: string
  month: number
  year: number
  finalNet: number
  liveCommission: number
  /** Prior-period adjustments included in finalNet. Signed: a correction can
   *  recover an overpayment as well as pay a shortfall. */
  liveAdjustment?: number
  /** Ownership rewards (revenue/profit share, incentives, bonuses) in finalNet. */
  liveOwnership?: number
  salaryCategory: string
  /**
   * The bank account the salary left from. Without it the cash-book salary
   * row had no account at all, so every salary vanished from bank
   * reconciliation — ₹30,677 of Kotak salaries had to be fixed by hand in
   * Sep 2026. Omitted → the default bank account.
   */
  bankAccountId?: string | null
}

export async function markPayrollPaid(
  input: MarkPaidInput,
): Promise<ActionResult<{ updates: Record<string, unknown> }>> {
  const guard = await requirePermission(PERMS.PAYROLL_MARK_PAID)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const today = todayISO()

  // What is paid is worked out HERE, from the sources — never the browser's
  // numbers, which could be stale (Aug 2026 paid a stale ownership figure;
  // Sep 2026 lost ownership and the correction to ₹0).
  const { data: rec } = await admin.from('payroll')
    .select('employee_id, month, year, status, base_salary, bonus, ownership_earned, advances_deducted, other_deductions')
    .eq('id', input.id).maybeSingle()
  if (!rec) return { ok: false, error: 'Payroll record not found' }
  if ((rec as { status: string }).status === 'paid') return { ok: false, error: 'Already paid' }
  const live = await liveFigures(admin, rec as Parameters<typeof liveFigures>[1])
  if ('error' in live) return { ok: false, error: live.error }
  const fresh = {
    commission_earned: live.commission, ownership_earned: live.ownership,
    adjustment_earned: live.adjustment, net_salary: live.net,
  }
  // The figures moved since the confirmation was shown: save them, do NOT pay,
  // and let the owner confirm the real amount.
  if (Math.abs(live.net - input.finalNet) >= 1) {
    await admin.from('payroll').update(fresh).eq('id', input.id)
    revalidatePath(REVALIDATE)
    return {
      ok: false,
      error: `The amount changed to ₹${Math.round(live.net).toLocaleString('en-IN')} (was ₹${Math.round(input.finalNet).toLocaleString('en-IN')} on screen). Nothing was paid — check it and Mark Paid again.`,
      data: { updates: fresh },
    }
  }
  const updates: Record<string, unknown> = { status: 'paid', paid_date: today, ...fresh }

  // The Cash Book outflow is only the part not already covered by allocations
  // made in the Cash Book — otherwise a payslip paid partly by hand got a
  // second full outflow. Read BEFORE the payslip is touched: a failed read is
  // not "nothing allocated", and paying the full net on top of it would be
  // that second outflow.
  const { data: allocs, error: allocsErr } = await admin.from('cashbook_payroll_allocations')
    .select('allocated_amount').eq('payroll_id', input.id).is('deleted_at', null)
  if (allocsErr) {
    return { ok: false, error: `Nothing was paid — what the Cash Book already holds against this payslip could not be read (${allocsErr.message}). Try again.` }
  }
  const alreadyAllocated = ((allocs ?? []) as { allocated_amount: number | null }[])
    .reduce((sum, a) => sum + (Number(a.allocated_amount) || 0), 0)
  const toPay = Math.round((live.net - alreadyAllocated) * 100) / 100
  // That outflow is dated today, so the month lock applies here as it does on
  // the Cash Book page. Checked before the payslip is touched, so a refusal
  // leaves nothing behind. A payslip already covered in full writes no entry
  // and is not held up.
  if (toPay > 0) {
    const lockErr = await cashbookLockError(admin, [today])
    if (lockErr) return { ok: false, error: `Nothing was paid. ${lockErr}` }
  }

  // Only a still-pending row: a second click or tab that passed the check
  // above while the figures were worked out pays nothing.
  const { data: flipped, error: updateErr } = await admin
    .from('payroll')
    .update(updates)
    .eq('id', input.id)
    .eq('status', 'pending')
    .select('id')
  if (updateErr) return { ok: false, error: updateErr.message }
  if (!flipped?.length) return { ok: false, error: 'Already paid' }

  // Cash Book outflow, allocated to this payslip so the entry shows "Fully
  // Allocated" (the amount was worked out above, before the payslip changed).
  if (toPay > 0) {
    const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
    const monthName = MONTHS[input.month - 1]
    // No `created_by` — that column marks hand-typed cash-book rows for the
    // per-entry ownership basis, and this row is machine-written by marking
    // payroll paid. `employee_id` below is who the salary is FOR, not who
    // typed anything.
    // Only an ACTIVE account is accepted; anything else falls back to the
    // default, so a stale id from an old tab can't write a dead account.
    const { data: accounts } = await admin
      .from('bank_accounts')
      .select('id, is_default')
      .eq('is_active', true)
    const active = (accounts || []) as { id: string; is_default: boolean | null }[]
    const bankAccountId =
      active.find(a => a.id === input.bankAccountId)?.id
      ?? active.find(a => a.is_default)?.id
      ?? null
    // The salary category is looked up here by its account code; the id the
    // browser sends is only a fallback.
    const { data: salaryCat } = await admin.from('cashbook_categories')
      .select('id').eq('account_code', 'opex.salaries').eq('is_active', true).limit(1).maybeSingle()
    const salaryRow = {
      entry_date:  today,
      bank_account_id: bankAccountId,
      type:        'outflow',
      category_id: (salaryCat as { id: string } | null)?.id ?? input.salaryCategory,
      employee_id: input.employeeId,
      description: `Salary — ${input.employeeCqid} — ${monthName} ${input.year}`,
      amount:      toPay,
      amount_inr:  toPay,
      currency:    'INR',
      reference:   `payroll:${input.id}`,
      scope:       'company' as const,   // salaries are company opex on the P&L
    }
    const { data: entry, error: entryErr } = await retryWithoutScope(strip =>
      admin.from('cashbook_entries').insert(strip ? withoutScope(salaryRow) : salaryRow).select('id').single()
    )
    // Insert fires the trigger that marks the payroll allocation status.
    const { error: allocErr } = entry
      ? await admin.from('cashbook_payroll_allocations').insert({
          cashbook_entry_id: entry.id,
          payroll_id:        input.id,
          allocated_amount:  toPay,
        })
      : { error: null }
    if (!entry || allocErr) {
      // No expense was recorded: put the payslip back so it is not Paid
      // with no money out.
      if (entry) await admin.from('cashbook_entries').update({ deleted_at: new Date().toISOString() }).eq('id', entry.id)
      await admin.from('payroll').update({ status: 'pending', paid_date: null }).eq('id', input.id)
      revalidatePath(REVALIDATE)
      return { ok: false, error: `Nothing was paid — the Cash Book entry could not be saved (${entryErr?.message ?? allocErr?.message ?? 'unknown error'}).`, data: { updates: fresh } }
    }
  }

  // The adjustments this payslip just discharged are now history. Stamped with
  // the paying period, they never surface in a future draft again.
  if (live.adjustment !== 0) {
    const settled = await settleAdjustments(admin, input.employeeId, input.month, input.year).catch(() => null)
    if (!settled) console.error('[payroll] settleAdjustments failed for', input.id)
  }
  // A negative correction bigger than the month's pay: the payslip pays 0
  // and the part it could not absorb waits for the next payslip.
  await carryForwardShortfall(admin, input.employeeId, input.month, input.year, live.rawNet, live.adjustment)

  await logActivity({
    actorId:    guard.employeeId,
    subjectId:  input.employeeId,
    entityType: 'payroll',
    entityId:   input.id,
    action:     'marked_paid',
    detail:     { month: input.month, year: input.year, net: live.net, cqid: input.employeeCqid, cashbook: toPay > 0 ? toPay : 0 },
  })

  revalidatePath(REVALIDATE)
  return { ok: true, data: { updates } }
}

// ─── Close without payment ───────────────────────────────────────────────────

/**
 * Close a payslip that was already paid outside the app: it becomes Paid AS
 * SAVED, and NOTHING is written to the Cash Book (Mark Paid would add a salary
 * outflow dated today — a fake payment for an old month).
 *
 * The saved figures are kept, not recomputed: the payslip is the record of
 * what was paid by hand. Recomputing would rewrite hand-entered 2023–2024
 * payslips (₹9,030 and the like) from contribution scores that may not exist
 * for those months. Undo works the same as for a normal payment.
 */
export async function closePayrollWithoutPayment(
  id: string,
): Promise<ActionResult<{ updates: Record<string, unknown> }>> {
  const guard = await requirePermission(PERMS.PAYROLL_MARK_PAID)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data: rec } = await admin.from('payroll')
    .select('employee_id, month, year, status, net_salary, adjustment_earned, employee:employees(cqid)')
    .eq('id', id).maybeSingle()
  if (!rec) return { ok: false, error: 'Payroll record not found' }
  const r = rec as unknown as {
    employee_id: string; month: number; year: number; status: string
    net_salary: number | null; adjustment_earned: number | null; employee: { cqid: string } | null
  }
  if (r.status === 'paid') return { ok: false, error: 'Already paid' }

  const updates: Record<string, unknown> = {
    status: 'paid',
    paid_date: closedPaidDate(r.month, r.year, todayISO()),
  }
  // Only a still-pending row: a payment landing at the same moment wins.
  const { data: closed, error } = await admin.from('payroll')
    .update(updates).eq('id', id).eq('status', 'pending').select('id')
  if (error) return { ok: false, error: error.message }
  // And when it did win, say so. This used to answer "closed" with no row
  // changed: the screen showed the payslip closed with no Cash Book entry and
  // last month's date, while the payment that got there first had written a
  // salary outflow dated today.
  if (!closed?.length) {
    return { ok: false, error: 'This payslip was paid or closed from another screen a moment ago. Refresh the page to see it.' }
  }

  // Same as a real payment: the corrections this payslip carried are discharged.
  if ((Number(r.adjustment_earned) || 0) !== 0) {
    await settleAdjustments(admin, r.employee_id, r.month, r.year).catch(() => ({ settled: 0 }))
  }

  void logActivity({
    actorId:    guard.employeeId,
    subjectId:  r.employee_id,
    entityType: 'payroll',
    entityId:   id,
    action:     'marked_paid',
    detail:     { month: r.month, year: r.year, net: Number(r.net_salary) || 0, cqid: r.employee?.cqid, outside_app: true, cashbook: false },
  })

  revalidatePath(REVALIDATE)
  return { ok: true, data: { updates } }
}

// ─── Mark Unpaid ─────────────────────────────────────────────────────────────

export async function markPayrollUnpaid(id: string): Promise<ActionResult<{ updates: Record<string, unknown> }>> {
  const guard = await requirePermission(PERMS.PAYROLL_MARK_PAID)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { data: rec } = await admin.from('payroll')
    .select('employee_id, month, year, status, net_salary, base_salary, commission_earned, bonus, ownership_earned, advances_deducted, other_deductions')
    .eq('id', id).maybeSingle()
  if (!rec) return { ok: false, error: 'Payroll record not found' }
  if ((rec as { status: string }).status !== 'paid') return { ok: false, error: 'This payslip is not paid.' }

  // The salary entry this payment wrote, found BEFORE anything is changed.
  // Undoing removes it from the Cash Book, so the month lock applies to its
  // date as it does to deleting it on the Cash Book page. A failed read is not
  // "no entry": the payslip would go back to Pending with its outflow still in
  // the books, and paying it again would write a second one.
  const { data: salaryEntries, error: salaryErr } = await admin
    .from('cashbook_entries')
    .select('id, entry_date')
    .eq('reference', `payroll:${id}`)
    .is('deleted_at', null)
  if (salaryErr) {
    return { ok: false, error: `Nothing was changed — this payslip's Cash Book entry could not be read (${salaryErr.message}). Try again.` }
  }
  const salaryRows = (salaryEntries ?? []) as { id: string; entry_date: string | null }[]
  if (salaryRows.length > 0) {
    const lockErr = await cashbookLockError(admin, salaryRows.map(e => e.entry_date))
    if (lockErr) return { ok: false, error: `Nothing was changed. ${lockErr}` }
  }

  // Corrections this payment settled return to THIS payslip (not next
  // month's): un-settle them and put their total back on the record, with the
  // net recomputed, so the pending payslip shows exactly what re-paying pays.
  const restore: Record<string, unknown> = {}
  const r = rec as { employee_id: string; month: number; year: number; net_salary: number | null; base_salary: number | null; commission_earned: number | null; bonus: number | null; ownership_earned: number | null; advances_deducted: number | null; other_deductions: number | null }
  await dropCarryForward(admin, r.employee_id, r.month, r.year).catch(() => undefined)
  await unsettleAdjustments(admin, r.employee_id, r.month, r.year).catch(() => ({ reopened: 0, pendingTotal: 0 }))
  // This payslip is pending again, so it is now the one that carries them
  // (the earliest pending after the last paid month).
  const placement = await loadAdjustmentPlacement(admin, [{ employeeId: r.employee_id, month: r.month, year: r.year }])
  const adjustment = placement.adjustmentFor(r.employee_id, r.month, r.year)
  restore.adjustment_earned = adjustment
  restore.net_salary = payrollRowNet(r, { adjustment })

  const { error } = await admin
    .from('payroll')
    .update({ status: 'pending', paid_date: null, ...restore })
    .eq('id', id)
    .eq('status', 'paid')
  if (error) return { ok: false, error: error.message }

  // Soft-delete the auto-created salary entry (+ its allocations) instead of
  // hard-deleting: financial history stays auditable, matching the soft-delete
  // convention everywhere else. Hard delete relied on the FK cascade to remove
  // allocations; here we retire them explicitly, and the sync_payroll_payments
  // trigger re-derives the payroll status from the surviving active rows.
  const now = new Date().toISOString()
  const entryIds = salaryRows.map(e => e.id)
  // The payslip is Pending by now. When its outflow could not be taken out of
  // the Cash Book, paying again would write a second one, so say it plainly.
  let entryNotRemoved: string | null = null
  if (entryIds.length > 0) {
    // (Its allocation is also covered by the release of every allocation on
    // this payslip just below.)
    await admin.from('cashbook_payroll_allocations')
      .update({ deleted_at: now })
      .in('cashbook_entry_id', entryIds)
      .is('deleted_at', null)
    const { error: entryDelErr } = await admin.from('cashbook_entries')
      .update({ deleted_at: now })
      .in('id', entryIds)
    entryNotRemoved = entryDelErr?.message ?? null
  }
  // Allocations made by hand in the Cash Book are released too (their entries
  // stay, unallocated), so a pending payslip never keeps money against it and
  // paying it again does not count that money twice.
  const { data: detached } = await admin.from('cashbook_payroll_allocations')
    .update({ deleted_at: now })
    .eq('payroll_id', id)
    .is('deleted_at', null)
    .select('cashbook_entry_id')
  const detachedEntries = ((detached ?? []) as { cashbook_entry_id: string }[]).map(a => a.cashbook_entry_id)

  await logActivity({
    actorId:    guard.employeeId,
    subjectId:  r.employee_id,
    entityType: 'payroll',
    entityId:   id,
    action:     'edited',
    detail:     {
      status_change: 'paid → pending', month: r.month, year: r.year, net: Number(r.net_salary) || 0,
      cashbookRemoved: entryIds, cashbookDetached: detachedEntries,
    },
  })

  revalidatePath(REVALIDATE)
  return {
    ok: true,
    data: { updates: { status: 'pending', paid_date: null, ...restore } },
    ...(entryNotRemoved ? {
      warning: `The payslip is Pending again, but its salary entry is still in the Cash Book (${entryNotRemoved}). Delete that entry in the Cash Book before you pay this payslip again, or the salary is counted twice.`,
    } : {}),
  }
}

// ─── Toggle Reveal Salary ─────────────────────────────────────────────────────

export async function toggleRevealSalary(
  empId: string,
  current: boolean,
): Promise<ActionResult> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const admin = createAdminClient()
  const { error } = await admin
    .from('employees')
    .update({ reveal_salary: !current })
    .eq('id', empId)
  if (error) return { ok: false, error: error.message }

  return { ok: true }
}

// ─── Salary Advance ───────────────────────────────────────────────────────────

export interface AdvanceInput {
  employee_id: string
  amount: number
  advance_date: string
  reason: string
  repayment_type: string
}

export async function createSalaryAdvance(
  input: AdvanceInput,
): Promise<ActionResult<{ row: any }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  // The form's own checks are the browser's. Without these a ₹0 advance was
  // saved as pending for good (no deduction ever closes it), and a negative
  // one took money OFF what the person still owes.
  if (!input.employee_id) return { ok: false, error: 'Choose who the advance is for.' }
  const amount = Number(input.amount)
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Enter an advance amount above zero.' }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('salary_advances')
    .insert({ ...input, amount, status: 'pending' })
    .select('*, employee:employees(id, cqid)')
    .single()
  if (error) return { ok: false, error: error.message }

  revalidatePath(REVALIDATE)
  return { ok: true, data: { row: data } }
}

// ─── Credit Ledger ────────────────────────────────────────────────────────────

export interface CreditInput {
  entity_type: string
  entity_id: string
  credit_type: string
  amount: number
  credit_date: string
  notes: string
}

export async function createCreditEntry(
  input: CreditInput,
): Promise<ActionResult<{ row: any }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  // This inserted whatever it was sent. See creditLineRefusal and
  // creditReturnRefusal for what that let through.
  if (!input.entity_id) return { ok: false, error: 'Choose who the credit is for.' }
  const amount = Number(input.amount)
  const bad = creditLineRefusal(input.credit_type, amount)
  if (bad) return { ok: false, error: bad }

  const admin = createAdminClient()
  if (input.credit_type === 'returned') {
    // The same balance the Credits tab shows and Settle checks: by CQID.
    const { movements, error: readError } = await readCreditMovements(admin)
    if (readError) {
      return { ok: false, error: 'What is owed could not be read, so the return was not saved. Try again.' }
    }
    const { data: emp, error: empError } = await admin
      .from('employees').select('cqid').eq('id', input.entity_id).maybeSingle()
    if (empError) {
      return { ok: false, error: 'What is owed could not be read, so the return was not saved. Try again.' }
    }
    const cqid = (emp as { cqid: string | null } | null)?.cqid ?? null
    const outstanding = buildCreditLedger(movements).balances
      .find((b: CreditBalance) => b.employeeCqid === cqid)?.outstandingInr ?? 0
    const over = creditReturnRefusal(outstanding, amount, cqid ?? 'This person')
    if (over) return { ok: false, error: over }
  }

  const { data, error } = await admin
    .from('credit_ledger')
    .insert({ ...input, amount })
    .select('*, employee:employees(id, cqid)')
    .single()
  if (error) return { ok: false, error: error.message }

  revalidatePath(REVALIDATE)
  return { ok: true, data: { row: data } }
}

// ─── Settling credit given ────────────────────────────────────────────────

export interface ConvertCreditInput {
  /** Whose balance this settles. null settles the unattributed bucket. */
  entityId: string | null
  entityType?: string
  kind: 'returned' | 'converted_drawings' | 'converted_salary'
  amount: number
  date: string
  note?: string | null
}

/**
 * Settle part or all of what somebody owes.
 *
 * Three endings, and they are not the same kind of thing:
 *
 *   returned            the cash came back
 *   converted_drawings  it is not coming back — the owner's share. Out of
 *                       P&L either way, so this changes who is owed and
 *                       nothing else.
 *   converted_salary    an advance became pay. The business has now SPENT
 *                       the money where before it held a receivable.
 *
 * NO CASHBOOK ENTRY IS WRITTEN, deliberately. The cash left the bank once,
 * when the credit was given; writing a second entry now would take it out
 * twice and the bank balance would go wrong. A conversion reclassifies
 * money that has already moved — see credit-ledger.ts for how P&L is meant
 * to pick converted_salary up.
 *
 * REFUSES TO OVER-SETTLE. Converting ₹60,000 of a ₹50,000 credit would put
 * the balance at −₹10,000 and quietly add ₹10,000 to expected cash, which
 * is the kind of wrong number nobody goes looking for.
 */
export async function convertCredit(
  input: ConvertCreditInput,
): Promise<ActionResult<{ outstandingAfter: number; row: any }>> {
  const guard = await requirePermission(PERMS.PAYROLL_EDIT)
  if (!guard.ok) return { ok: false, error: guard.error }

  const amount = Math.abs(Number(input.amount) || 0)
  const admin = createAdminClient()
  // A read that failed is not an empty ledger: it used to be answered with
  // "Nothing is outstanding to settle", which sent the person looking for a
  // mistake in their own entry.
  const { movements, error: readError } = await readCreditMovements(admin)
  if (readError) return { ok: false, error: 'What is owed could not be read, so nothing was settled. Try again.' }
  const ledger = buildCreditLedger(movements)

  // Match on the CQID the ledger reports, so the balance being checked is
  // the one the screen is showing.
  let cqid: string | null = null
  if (input.entityId) {
    const { data: emp, error: empError } = await admin
      .from('employees').select('cqid').eq('id', input.entityId).maybeSingle()
    // Not read is not "nobody": with no CQID the check below would run against
    // the balance nobody is recorded against, and a pass would save the
    // settlement on this person.
    if (empError) return { ok: false, error: 'What is owed could not be read, so nothing was settled. Try again.' }
    cqid = emp?.cqid ?? null
  }
  const balance = ledger.balances.find((b: CreditBalance) => b.employeeCqid === cqid)
  const outstanding = balance?.outstandingInr ?? 0
  const refusal = settlementRefusal(outstanding, amount)
  if (refusal) return { ok: false, error: refusal }

  const { data: row, error } = await admin.from('credit_ledger').insert({
    entity_type: input.entityType || 'employee',
    entity_id: input.entityId,
    credit_type: input.kind,
    amount,
    credit_date: input.date,
    settles_note: input.note || null,
    notes: input.note || null,
  }).select('*, employee:employees(id, cqid)').single()
  if (error) return { ok: false, error: error.message }

  await logActivity({
    action: 'credit.settled',
    entityType: 'payroll',
    entityId: input.entityId ?? 'unattributed',
    detail: { kind: input.kind, amount, outstandingBefore: outstanding },
  })

  revalidatePath(REVALIDATE)
  return { ok: true, data: { outstandingAfter: outstanding - amount, row } }
}

// ─── Hold part of a payslip for later ────────────────────────────────────────

type PendingRow = {
  id: string; employee_id: string; month: number; year: number; status: string
  base_salary: number | null; commission_earned: number | null; bonus: number | null
  ownership_earned: number | null; advances_deducted: number | null; other_deductions: number | null
}
const PENDING_COLS = 'id, employee_id, month, year, status, base_salary, commission_earned, bonus, ownership_earned, advances_deducted, other_deductions'

/**
 * After a hold is made or released: put the employee's corrections back on
 * the one pending payslip that carries them, and rework that net. Only the
 * correction and the net change — rewards and ownership stay as saved.
 */
async function replaceAdjustments(
  admin: ReturnType<typeof createAdminClient>, employeeId: string,
): Promise<{ id: string; updates: { adjustment_earned: number; net_salary: number } }[]> {
  const { data } = await admin.from('payroll').select(PENDING_COLS).eq('employee_id', employeeId).neq('status', 'paid')
  const rows = (data ?? []) as PendingRow[]
  if (!rows.length) return []
  const placement = await loadAdjustmentPlacement(admin)
  const out: { id: string; updates: { adjustment_earned: number; net_salary: number } }[] = []
  for (const r of rows) {
    const adjustment = placement.adjustmentFor(r.employee_id, r.month, r.year)
    const updates = {
      adjustment_earned: adjustment,
      net_salary: payrollRowNet(r, { adjustment }),
    }
    await admin.from('payroll').update(updates).eq('id', r.id).neq('status', 'paid')
    out.push({ id: r.id, updates })
  }
  return out
}

export interface HoldInput { payrollId: string; amount: number; note: string }

/** Keep `amount` back from one pending payslip; it waits under "Held" until released. */
export async function holdFromPayslip(
  input: HoldInput,
): Promise<ActionResult<{ changed: { id: string; updates: Record<string, unknown> }[] }>> {
  const guard = await requirePermission(PERMS.PAYROLL_MARK_PAID)
  if (!guard.ok) return { ok: false, error: guard.error }
  const note = String(input.note ?? '').trim()
  if (!note) return { ok: false, error: 'Say what is being held (for example the job).' }

  const admin = createAdminClient()
  const { data: rec } = await admin.from('payroll').select(PENDING_COLS).eq('id', input.payrollId).maybeSingle()
  const r = rec as PendingRow | null
  // The amount this payslip pays right now, worked out here from the sources.
  const live = r && r.status !== 'paid' ? await liveFigures(admin, r) : null
  if (live && 'error' in live) return { ok: false, error: live.error }
  const amount = Number(input.amount)
  const refusal = holdRefusal(amount, r ? { status: r.status, net: live ? live.net : 0 } : null)
  if (refusal) return { ok: false, error: refusal }

  // A hold rides the payslip that carries the employee's corrections. An old
  // unpaid payslip from before a later paid month is not that payslip.
  const { data: all } = await admin.from('payroll').select('month, year, status').eq('employee_id', r!.employee_id)
  const target = pickAdjustmentTarget((all ?? []) as { month: number; year: number; status: string }[])
  if (!target || target.month !== r!.month || target.year !== r!.year) {
    return { ok: false, error: 'An amount can only be held from the earliest unpaid payslip after the last paid month.' }
  }

  const made = await createHold(admin, {
    employeeId: r!.employee_id, month: r!.month, year: r!.year, amount, note, actorId: guard.employeeId ?? null,
  })
  if (!made.ok) return { ok: false, error: made.error }
  const changed = await replaceAdjustments(admin, r!.employee_id)

  void logActivity({
    actorId: guard.employeeId, subjectId: r!.employee_id, entityType: 'payroll', entityId: input.payrollId,
    action: 'payroll_amount_held', detail: { month: r!.month, year: r!.year, amount, note, key: made.key },
  })
  revalidatePath(REVALIDATE)
  return { ok: true, data: { changed } }
}

/** Let a held amount go: back onto its unpaid payslip, or onto the next open one. */
export async function releaseHeldAmount(
  key: string,
): Promise<ActionResult<{ outcome: 'removed' | 'released'; changed: { id: string; updates: Record<string, unknown> }[] }>> {
  const guard = await requirePermission(PERMS.PAYROLL_MARK_PAID)
  if (!guard.ok) return { ok: false, error: guard.error }
  if (!/^[0-9a-f-]{36}$/i.test(String(key))) return { ok: false, error: 'This hold no longer exists.' }

  const admin = createAdminClient()
  const res = await releaseHold(admin, key)
  if (!res.ok) return { ok: false, error: res.error }
  const changed = await replaceAdjustments(admin, res.employeeId)

  void logActivity({
    actorId: guard.employeeId, subjectId: res.employeeId, entityType: 'payroll', entityId: key,
    action: 'payroll_hold_released', detail: { key, outcome: res.outcome },
  })
  revalidatePath(REVALIDATE)
  return { ok: true, data: { outcome: res.outcome, changed } }
}
