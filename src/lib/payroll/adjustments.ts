/**
 * Prior-period adjustment ledger — closed books are never reopened.
 *
 * THE WORKFLOW THIS SUPPORTS: a task is remembered late and created with its
 * ORIGINAL date, landing in a month whose payroll is already paid. Standard
 * accounting says you do not reopen a closed period; you post the correction
 * to the current open one. That is exactly what happens here:
 *
 *   1. detectAdjustments() compares, per employee, what a CLOSED month's
 *      contribution earnings are NOW against what that month's payroll
 *      actually PAID. Any difference is recorded as an adjustment with full
 *      lineage (which month, how much, why).
 *   2. settleAdjustments() attaches the open adjustments to the current open
 *      payroll, where they appear as a visible "Prior-period adjustment" line
 *      and are paid alongside that month's salary.
 *
 * The source month's payroll, profit snapshot and reports never change.
 * Analytical views (Contribution Analysis) still show the work in its true
 * month — that is correct: reports show when work happened, payroll shows when
 * money moved, and this ledger is the auditable bridge between the two.
 *
 * THE CONTRIBUTION ENGINE IS NOT TOUCHED. This module only READS
 * contribution_scores; it never recomputes, rewrites or reweights them.
 *
 * Deltas are SIGNED. A late task produces a positive adjustment (owed to the
 * employee); a deleted or re-priced task can produce a negative one (overpaid).
 * Both are shown explicitly rather than silently dropped — hiding an overpayment
 * would make payroll disagree with the ledger.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { isMonthFinalized } from './compute'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { monthBounds } from '@/lib/finance/profit'

// Canonical money rounding — a local Math.round(n * 100) / 100 disagrees at
// the .xx5 midpoints (1.005 -> 1.00 instead of 1.01). See currency.ts round2.
import { loadAdjustmentChanges, netEffect, type AdjustmentChange } from './adjustment-changes'
import { round2 as r2 } from '@/lib/calculations/currency'
import { isHeld } from './holds'

/** Ignore sub-rupee drift — rounding noise is not an adjustment. */
const MATERIALITY_INR = 1

/** One task standing behind an adjustment, for the "why" trail. */
export interface AdjustmentTaskLine {
  taskId: string
  taskNumber: number | null
  title: string | null
  taskDate: string | null
  earningsInr: number
  /** Set when the task has been soft-deleted since the month was paid. */
  deletedAt?: string | null
}

/**
 * What an adjustment is made of, captured AT DETECTION TIME.
 *
 * It has to be captured here because it is not reconstructable later: a task
 * that is permanently deleted takes its contribution score with it, and then
 * nothing in the database can say what the difference was for.
 */
export interface AdjustmentLineage {
  /** The tasks that make up the month's earnings TODAY. */
  tasks: AdjustmentTaskLine[]
  /**
   * Tasks from that month, still scored for this employee, that have been
   * soft-deleted since. On a negative adjustment these are usually the cause.
   */
  removedTasks: AdjustmentTaskLine[]
  /**
   * The part of the delta that removed tasks do NOT explain — a permanently
   * deleted task, a re-priced one, or a re-scored contribution. Named rather
   * than hidden so an unexplained figure is visibly unexplained.
   */
  unexplainedInr: number
}

export interface DetectedAdjustment {
  employeeId: string
  sourceMonth: number
  sourceYear: number
  amountInr: number
  currentEarningsInr: number
  paidCommissionInr: number
  lineage?: AdjustmentLineage
}

/**
 * The comparison itself, kept pure so it can be tested without a database.
 *
 * `paid` is what the closed month's payslips actually paid; `current` is what
 * the contribution engine says those employees earned in that month today.
 *
 * Only employees who were PAID for the month are adjusted. Someone whose first
 * earnings in that month appeared after it closed has no paid baseline to
 * correct — there is nothing to reconcile against, and inventing a correction
 * for them would pay from a period that never accounted for them.
 */
export function computeDeltas(
  paid: Map<string, number>,
  current: Map<string, number>,
  sourceMonth: number,
  sourceYear: number,
  /** employeeId → the tasks behind today's figure. Optional: callers that only
   *  need the amount (and every existing test) can leave it out. */
  liveTasks?: Map<string, AdjustmentTaskLine[]>,
  /** employeeId → that month's tasks this employee is still scored on, since
   *  soft-deleted. The usual explanation for a negative delta. */
  removedTasks?: Map<string, AdjustmentTaskLine[]>,
): DetectedAdjustment[] {
  const out: DetectedAdjustment[] = []
  for (const [employeeId, paidInr] of paid) {
    const currentInr = r2(current.get(employeeId) || 0)
    const delta = r2(currentInr - paidInr)
    if (Math.abs(delta) < MATERIALITY_INR) continue

    let lineage: AdjustmentLineage | undefined
    if (liveTasks || removedTasks) {
      const removed = removedTasks?.get(employeeId) ?? []
      // A removed task used to pay the employee, so it explains a NEGATIVE
      // delta of its own size. Whatever is left over is something else.
      const explained = r2(removed.reduce((sum, t) => sum + t.earningsInr, 0))
      lineage = {
        tasks: liveTasks?.get(employeeId) ?? [],
        removedTasks: removed,
        unexplainedInr: r2(delta + explained),
      }
    }

    out.push({
      employeeId,
      sourceMonth,
      sourceYear,
      amountInr: delta,
      currentEarningsInr: currentInr,
      paidCommissionInr: paidInr,
      lineage,
    })
  }
  return out
}

/**
 * What each employee has already been paid for a closed month: the payslip's
 * commission plus every correction for that month already settled. Payslips
 * closed outside the app (hand-entered figures) are left out — there is no
 * score-based baseline to correct.
 */
export function paidBaselines(
  paidRows: { id: string; employee_id: string; commission_earned: number | null }[],
  settled: { employee_id: string; amount_inr: number | null }[],
  outsideAppIds: Set<string>,
): Map<string, number> {
  const settledBy = new Map<string, number>()
  for (const r of settled) settledBy.set(r.employee_id, (settledBy.get(r.employee_id) || 0) + Number(r.amount_inr || 0))
  const out = new Map<string, number>()
  for (const p of paidRows) {
    if (outsideAppIds.has(p.id)) continue
    out.set(p.employee_id, r2(Number(p.commission_earned || 0) + (settledBy.get(p.employee_id) || 0)))
  }
  return out
}

/**
 * Contribution earnings a closed month would produce today, per employee,
 * against what its payroll actually paid.
 *
 * Read-only: no writes, so no finalized-month guard is needed here. The guard
 * lives on the writers below.
 */
export async function detectAdjustments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<DetectedAdjustment[]> {
  const { start, nextStart } = monthBounds(month, year)

  // What the month's payroll paid (only finalized rows represent real money).
  //
  // Every read in this function THROWS on failure (both callers catch). A
  // short read is not a degraded answer here: earnings that went unread look
  // like earnings that were removed, and would be recorded as an overpayment
  // to claw back.
  const { data: payrollRows, error: payrollError } = await admin
    .from('payroll')
    .select('id, employee_id, commission_earned, status')
    .eq('month', month)
    .eq('year', year)
  if (payrollError) throw new Error(`[payroll/adjustments] could not read payroll: ${payrollError.message}`)
  const paidRows = ((payrollRows || []) as { id: string; employee_id: string; commission_earned: number | null; status: string }[])
    .filter(p => p.status === 'paid')
  // Nothing was ever paid for this month — there is no baseline to adjust
  // against, so the month is simply still open in payroll terms.
  if (paidRows.length === 0) return []

  // Payslips closed with "Already paid outside the app" keep hand-entered
  // figures that were never meant to match contribution scores, so they are
  // not a baseline to correct against (comparing them would claw money back).
  // The latest payment entry in the activity log says how each was closed.
  const { data: payLogs, error: payLogsError } = await admin
    .from('activity_logs')
    .select('entity_id, detail, created_at')
    .eq('entity_type', 'payroll')
    .eq('action', 'marked_paid')
    .in('entity_id', paidRows.map(p => p.id))
    .order('created_at', { ascending: false })
  if (payLogsError) throw new Error(`[payroll/adjustments] could not read payment history: ${payLogsError.message}`)
  const outsideApp = new Set<string>()
  const seenLog = new Set<string>()
  for (const l of (payLogs || []) as { entity_id: string; detail: { outside_app?: boolean } | null }[]) {
    if (seenLog.has(l.entity_id)) continue
    seenLog.add(l.entity_id)
    if (l.detail?.outside_app) outsideApp.add(l.entity_id)
  }

  // Corrections for this month that were already paid count as paid: the
  // baseline is the payslip's commission plus every settled correction, so a
  // second late change produces only its own difference.
  const { data: settledRows, error: settledError } = await admin
    .from('payroll_adjustments')
    .select('employee_id, amount_inr')
    .eq('source_month', month)
    .eq('source_year', year)
    .eq('reason', 'contribution_delta')
    .not('settled_at', 'is', null)
  if (settledError) throw new Error(`[payroll/adjustments] could not read settled adjustments: ${settledError.message}`)
  const paid = paidBaselines(paidRows, (settledRows || []) as { employee_id: string; amount_inr: number | null }[], outsideApp)
  if (paid.size === 0) return []

  // Every task in the month, live AND soft-deleted. The deleted ones are not
  // counted, but they are the usual explanation for a negative delta, and the
  // trail has to be captured now — a task that is later PERMANENTLY deleted
  // takes its contribution score with it and becomes unrecoverable.
  // Paged in a stable order — a month can exceed PostgREST's 1,000-row cap.
  const { data: tasks, error: tasksError } = await fetchAll(
    admin
      .from('tasks')
      .select('id, task_number, title, task_date, deleted_at')
      .gte('task_date', start)
      .lt('task_date', nextStart)
      .order('id'),
  )
  if (tasksError) throw new Error(`[payroll/adjustments] could not read the month's tasks: ${tasksError.message ?? 'unknown error'}`)
  const taskRows = (tasks || []) as {
    id: string; task_number: number | null; title: string | null
    task_date: string | null; deleted_at: string | null
  }[]
  const taskById = new Map(taskRows.map(t => [t.id, t]))

  const current = new Map<string, number>()
  const liveTasks = new Map<string, AdjustmentTaskLine[]>()
  const removedTasks = new Map<string, AdjustmentTaskLine[]>()

  const push = (
    map: Map<string, AdjustmentTaskLine[]>, employeeId: string, line: AdjustmentTaskLine,
  ) => {
    const list = map.get(employeeId)
    if (list) list.push(line)
    else map.set(employeeId, [line])
  }

  // Chunked AND paged: one chunk of tasks can carry more than 1,000 scores.
  const { data: scores, error: scoresError } = await fetchAllIn(
    ids => admin
      .from('contribution_scores')
      .select('task_id, employee_id, earnings_inr')
      .in('task_id', ids)
      .order('id'),
    taskRows.map(t => t.id),
  )
  if (scoresError) throw new Error(`[payroll/adjustments] could not read contribution scores: ${scoresError.message ?? 'unknown error'}`)
  for (const s of (scores || []) as {
    task_id: string; employee_id: string; earnings_inr: number | null
  }[]) {
    const task = taskById.get(s.task_id)
    if (!task) continue
    const earningsInr = Number(s.earnings_inr || 0)
    const line: AdjustmentTaskLine = {
      taskId: task.id,
      taskNumber: task.task_number,
      title: task.title,
      taskDate: task.task_date,
      earningsInr: r2(earningsInr),
    }
    if (task.deleted_at) {
      // Deliberately NOT added to `current` — the money total must keep
      // matching what the payroll engine itself counts, which is live tasks
      // only. This list exists to EXPLAIN the difference, not to change it.
      push(removedTasks, s.employee_id, { ...line, deletedAt: task.deleted_at })
    } else {
      current.set(s.employee_id, (current.get(s.employee_id) || 0) + earningsInr)
      push(liveTasks, s.employee_id, line)
    }
  }

  // Scores with no task, bucketed by calculated_at — the same rule
  // computeMonthlyCommissions uses, so they count on both sides.
  const { data: orphans, error: orphanError } = await fetchAll(
    admin
      .from('contribution_scores')
      .select('employee_id, earnings_inr, calculated_at')
      .is('task_id', null)
      .gte('calculated_at', start)
      .lt('calculated_at', nextStart)
      .order('calculated_at'),
  )
  if (orphanError) throw new Error(`[payroll/adjustments] could not read scores without a task: ${orphanError.message ?? 'unknown error'}`)
  for (const s of (orphans || []) as { employee_id: string; earnings_inr: number | null }[]) {
    current.set(s.employee_id, (current.get(s.employee_id) || 0) + Number(s.earnings_inr || 0))
  }

  const byDateDesc = (a: AdjustmentTaskLine, b: AdjustmentTaskLine) =>
    (b.taskDate || '').localeCompare(a.taskDate || '')
  for (const list of liveTasks.values()) list.sort(byDateDesc)
  for (const list of removedTasks.values()) list.sort(byDateDesc)

  return computeDeltas(paid, current, month, year, liveTasks, removedTasks)
}

/**
 * Record detected deltas for a closed month.
 *
 * HISTORICAL EARNINGS PROTECTION: this writes nothing unless the source month
 * really is closed. An open month needs no adjustment ledger — recalculating
 * its payroll picks the change up directly, and writing an adjustment as well
 * would pay the same rupees twice.
 *
 * One OPEN correction per employee per source month: re-running refreshes its
 * amount instead of stacking duplicates. Already-settled rows are left alone
 * (once money has moved, the record is history) and are part of the baseline
 * (see detectAdjustments), so a later change to the same month becomes a new
 * open row for just the difference.
 */
export async function recordAdjustments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  month: number,
  year: number,
): Promise<{ recorded: number; skipped?: 'open' }> {
  if (!(await isMonthFinalized(admin, month, year))) {
    return { recorded: 0, skipped: 'open' }
  }

  const detected = await detectAdjustments(admin, month, year)
  if (detected.length === 0) return { recorded: 0 }

  // The open corrections for this month, to update in place. Only
  // corrections: a hold (./holds.ts) is a different reason.
  const { data: open, error: openError } = await admin
    .from('payroll_adjustments')
    .select('id, employee_id')
    .eq('source_month', month)
    .eq('source_year', year)
    .eq('reason', 'contribution_delta')
    .is('settled_at', null)
    .order('detected_at')
  if (openError) throw new Error(`[payroll/adjustments] could not read open adjustments: ${openError.message}`)
  const openIdsBy = new Map<string, string[]>()
  for (const r of (open || []) as { id: string; employee_id: string }[]) {
    openIdsBy.set(r.employee_id, [...(openIdsBy.get(r.employee_id) ?? []), r.id])
  }

  // Which contribution edits caused each correction, from the audit trail —
  // only edits made after that month's payslip was paid count. Best-effort:
  // a failure here leaves the adjustment recorded, just without this detail.
  const { data: paidRows } = await admin
    .from('payroll').select('employee_id, paid_date')
    .eq('month', month).eq('year', year).eq('status', 'paid')
  const paidOn = new Map((paidRows || []).map((r: { employee_id: string; paid_date: string | null }) => [r.employee_id, r.paid_date]))
  const changesBy = new Map<string, AdjustmentChange[]>()
  for (const d of detected) {
    const since = paidOn.get(d.employeeId)
    changesBy.set(d.employeeId, await loadAdjustmentChanges(admin, d.employeeId, month, year, since ? `${since}T00:00:00Z` : undefined))
  }

  const rows = detected
    .map(d => ({
      employee_id: d.employeeId,
      source_month: d.sourceMonth,
      source_year: d.sourceYear,
      amount_inr: d.amountInr,
      reason: 'contribution_delta',
      breakdown: {
        currentEarningsInr: d.currentEarningsInr,
        paidCommissionInr: d.paidCommissionInr,
        note: 'Contribution earnings for a closed month changed after payroll was paid (typically a task entered later with its original date).',
        // The WHY, captured now because it cannot be reconstructed later.
        ...(d.lineage ? {
          tasks: d.lineage.tasks,
          removedTasks: d.lineage.removedTasks,
          // Edits to contributions explain part of the difference; what is
          // left is what nothing recorded accounts for.
          unexplainedInr: Math.round((d.lineage.unexplainedInr - netEffect(changesBy.get(d.employeeId) ?? [])) * 100) / 100,
        } : {}),
        changedTasks: changesBy.get(d.employeeId) ?? [],
      },
      detected_at: new Date().toISOString(),
    }))
  if (rows.length === 0) return { recorded: 0 }

  // Update the open row, or insert one. Two open rows for the same month (an
  // undone payment reopens a settled one) are folded into the first: the
  // amount above is already the whole open difference.
  let recorded = 0
  for (const row of rows) {
    const [keep, ...extra] = openIdsBy.get(row.employee_id) ?? []
    const { error } = keep
      ? await admin.from('payroll_adjustments').update(row).eq('id', keep).is('settled_at', null)
      : await admin.from('payroll_adjustments').insert(row)
    if (error) continue
    if (extra.length) await admin.from('payroll_adjustments').delete().in('id', extra).is('settled_at', null)
    recorded++
  }
  return { recorded }
}

export interface PendingAdjustment {
  id: string
  employeeId: string
  sourceMonth: number
  sourceYear: number
  amountInr: number
  reason: string
}

/** Unsettled adjustments, for the payroll draft and the month view. */
export async function loadPendingAdjustments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
): Promise<PendingAdjustment[]> {
  try {
    const { data, error } = await admin
      .from('payroll_adjustments')
      .select('id, employee_id, source_month, source_year, amount_inr, reason, breakdown')
      .is('settled_at', null)
      .order('source_year')
      .order('source_month')
    if (error) return []
    // An amount held for later (./holds.ts) waits: no payslip counts it yet.
    return (data || []).filter((r: Record<string, unknown>) => !isHeld(r)).map((r: Record<string, unknown>) => ({
      id: r.id as string,
      employeeId: r.employee_id as string,
      sourceMonth: Number(r.source_month),
      sourceYear: Number(r.source_year),
      amountInr: Number(r.amount_inr || 0),
      reason: String(r.reason || ''),
    }))
  } catch {
    return [] // pre-migration — no adjustments exist
  }
}

/** Pending totals per employee, for the payroll net calculation. */
export async function pendingAdjustmentTotals(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const a of await loadPendingAdjustments(admin)) {
    out[a.employeeId] = r2((out[a.employeeId] || 0) + a.amountInr)
  }
  return out
}

/**
 * Mark adjustments settled into the month that just paid them.
 *
 * NO finalized-month guard here, deliberately: this is called from
 * markPayrollPaid for the month being paid, at which point that month is
 * finalized BY DEFINITION. Guarding on `isMonthFinalized` would block the one
 * call that is supposed to happen. Protection comes from the other side
 * instead — a row is stamped once and `.is('settled_at', null)` never selects
 * it again, so settled history is immutable.
 *
 * This writes no earnings; it only records which payroll discharged an
 * existing ledger row.
 */
export async function settleAdjustments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  employeeId: string,
  month: number,
  year: number,
): Promise<{ settled: number }> {
  const { data: pending } = await admin
    .from('payroll_adjustments')
    .select('id, reason, breakdown')
    .eq('employee_id', employeeId)
    .is('settled_at', null)
  // Not the amounts held for later: this payslip did not pay them.
  const ids = (pending || []).filter((r: { reason?: string; breakdown?: unknown }) => !isHeld(r)).map((r: { id: string }) => r.id)
  if (ids.length === 0) return { settled: 0 }

  const { error } = await admin
    .from('payroll_adjustments')
    .update({ settled_month: month, settled_year: year, settled_at: new Date().toISOString() })
    .in('id', ids)
  return { settled: error ? 0 : ids.length }
}

/**
 * Undo of a payment: the adjustments that payslip settled go back to pending,
 * so they ride on that SAME month's payslip again when it is re-paid — never
 * postponed to next month. Returns the payslip's adjustment total afterwards
 * (every pending row for the employee — exactly what markPayrollPaid will
 * settle on the re-pay).
 */
export async function unsettleAdjustments(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  employeeId: string,
  month: number,
  year: number,
): Promise<{ reopened: number; pendingTotal: number }> {
  const { data: settled } = await admin
    .from('payroll_adjustments')
    .select('id')
    .eq('employee_id', employeeId)
    .eq('settled_month', month)
    .eq('settled_year', year)
  const ids = (settled || []).map((r: { id: string }) => r.id)
  if (ids.length) {
    await admin.from('payroll_adjustments')
      .update({ settled_month: null, settled_year: null, settled_at: null })
      .in('id', ids)
  }
  const totals = await pendingAdjustmentTotals(admin)
  return { reopened: ids.length, pendingTotal: totals[employeeId] || 0 }
}

// ── Negative correction bigger than the payslip ────────────────────────────

const CARRY_FORWARD = 'carry_forward'

/**
 * The part of a negative correction a payslip could not absorb (it paid ₹0).
 * Pure: `rawNet` is the payslip's net before the clamp at 0.
 */
export function carryForwardAmount(rawNet: number, adjustment: number): number {
  if (rawNet >= 0 || adjustment >= 0) return 0
  // Never more than the correction itself: deductions are not carried here.
  return r2(Math.max(rawNet, adjustment))
}

/**
 * Called after a payslip is paid. settleAdjustments has just settled ALL its
 * corrections; when the payslip could not absorb a negative one, the rest is
 * written as a new open row so the next payslip recovers it instead of it
 * being forgiven. At most one per paid month.
 */
export async function carryForwardShortfall(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  employeeId: string,
  month: number,
  year: number,
  rawNet: number,
  adjustment: number,
): Promise<void> {
  const amount = carryForwardAmount(rawNet, adjustment)
  if (amount === 0) return
  const { data: existing, error } = await admin.from('payroll_adjustments').select('id')
    .eq('employee_id', employeeId).eq('source_month', month).eq('source_year', year).eq('reason', CARRY_FORWARD)
  if (error || (existing ?? []).length) return
  await admin.from('payroll_adjustments').insert({
    employee_id: employeeId, source_month: month, source_year: year,
    amount_inr: amount, reason: CARRY_FORWARD,
    breakdown: { note: 'Part of a negative correction that this payslip could not absorb (it paid ₹0). Recovered from the next payslip.' },
    detected_at: new Date().toISOString(),
  })
}

/** Undo of a payment: its carried-forward amount goes away again if not yet recovered. */
export async function dropCarryForward(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  employeeId: string,
  month: number,
  year: number,
): Promise<void> {
  await admin.from('payroll_adjustments').delete()
    .eq('employee_id', employeeId).eq('source_month', month).eq('source_year', year)
    .eq('reason', CARRY_FORWARD).is('settled_at', null)
}

// ── Which ONE payslip carries the outstanding corrections ───────────────────

export interface PayslipKey { month: number; year: number; status: string }

/**
 * Outstanding corrections belong to exactly ONE payslip: the employee's
 * earliest pending payslip AFTER their last paid month.
 *
 * Previously every pending payslip that was recalculated or generated took the
 * whole pending total, so with several pending payslips (old unpaid months,
 * a multi-month Bulk Generate) one −₹291 could be deducted more than once.
 *
 *   Undo September          → last paid is August → September carries them
 *   correction found later  → September paid      → October carries them
 *   stale 2025 pending rows → before a later paid month → never chosen
 *
 * null when no such payslip exists yet — they wait for the next one.
 */
export function pickAdjustmentTarget(payslips: PayslipKey[]): { month: number; year: number } | null {
  const idx = (p: { month: number; year: number }) => p.year * 12 + p.month
  const lastPaid = Math.max(-Infinity, ...payslips.filter(p => p.status === 'paid').map(idx))
  const candidates = payslips.filter(p => p.status !== 'paid' && idx(p) > lastPaid).sort((a, b) => idx(a) - idx(b))
  return candidates.length ? { month: candidates[0].month, year: candidates[0].year } : null
}

/**
 * For every employee with outstanding corrections: the total, and the one
 * payslip that carries it. `adjustmentFor(emp, month, year)` returns the amount
 * that payslip should show — the total on the target, 0 on every other.
 * `extra` lists payslips about to be created (treated as pending).
 */
export async function loadAdjustmentPlacement(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  admin: SupabaseClient<any, any, any>,
  extra: { employeeId: string; month: number; year: number }[] = [],
): Promise<{ adjustmentFor: (employeeId: string, month: number, year: number) => number }> {
  const totals = await pendingAdjustmentTotals(admin)
  const ids = Object.keys(totals).filter(id => totals[id] !== 0)
  const targets = new Map<string, { month: number; year: number } | null>()
  if (ids.length) {
    const { data } = await admin.from('payroll').select('employee_id, month, year, status').in('employee_id', ids)
    const byEmp = new Map<string, PayslipKey[]>()
    for (const r of (data ?? []) as { employee_id: string; month: number; year: number; status: string }[]) {
      const list = byEmp.get(r.employee_id) ?? []
      list.push({ month: r.month, year: r.year, status: r.status })
      byEmp.set(r.employee_id, list)
    }
    for (const e of extra) {
      if (!totals[e.employeeId]) continue
      const list = byEmp.get(e.employeeId) ?? []
      if (!list.some(p => p.month === e.month && p.year === e.year)) list.push({ month: e.month, year: e.year, status: 'pending' })
      byEmp.set(e.employeeId, list)
    }
    for (const id of ids) targets.set(id, pickAdjustmentTarget(byEmp.get(id) ?? []))
  }
  return {
    adjustmentFor: (employeeId, month, year) => {
      const t = targets.get(employeeId)
      return t && t.month === month && t.year === year ? Math.round(totals[employeeId] || 0) : 0
    },
  }
}
