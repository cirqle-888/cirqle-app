import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { computeMonthlyCommissions } from '@/lib/payroll/compute'
import { computeNet, advanceRoom } from '@/lib/payroll/net'
import {
  loadPendingAdvances, pendingTotal, recoveryFor, applyAdvanceRecovery, undoAdvanceRecovery,
  recordPartRecoveries, payslipLabel, type EmployeeRecovery,
} from '@/lib/payroll/advance-recovery'
import { loadAdjustmentPlacement } from '@/lib/payroll/adjustments'
import { computeMonthlyOwnership } from '@/lib/ownership/engine'
import { notifyAdmins } from '@/lib/notifications/create'
import { logCronRun } from '@/lib/cron/log'
import { isCronAuthorized } from '@/lib/auth/cron'

/**
 * Monthly payroll auto-draft cron.
 *
 * Turns "open Payroll, click Bulk Generate, confirm" into "review what's
 * already drafted" — runs on the 1st of the month for the just-completed
 * PREVIOUS month (so every contribution score for that month is final).
 *
 * Drafts every active employee who is owed ANYTHING for the month — task
 * commission, a fixed base salary, or a prior-period adjustment. (It used to
 * require commission > 0, which meant support staff on a fixed salary and no
 * task contributions were never drafted at all.) Employees owed nothing are
 * still skipped, so no empty rows need manual cleanup.
 *
 * Skips anyone who already has a payroll row for that month/year (idempotent —
 * also backstopped by the table's UNIQUE(employee_id, month, year)).
 * Drafted rows land as status='pending', for review before being marked paid.
 * Never touches existing or paid records.
 *
 * Pending salary advances come off the draft the way Generate on the Payroll
 * screen takes them: never more than the payslip pays before them, oldest
 * advance first, and what is not covered stays pending
 * (lib/payroll/advance-recovery). The draft used to carry 0 here, and nothing
 * can add the deduction to a payslip that already exists, so an advance was
 * never recovered from a drafted payslip.
 *
 *   GET /api/cron/payroll-draft
 *
 * Auth: same shared-secret pattern as /api/cron/cleanup-product-images.
 * Schedule on the 1st of each month in vercel.json.
 */


export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }

  const admin = createAdminClient()

  // Previous calendar month (1-indexed), wrapping the year at January.
  const now = new Date()
  const month = now.getMonth() === 0 ? 12 : now.getMonth()
  const year = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()

  const commissionRes = await computeMonthlyCommissions(admin, month, year)
  if (!commissionRes.ok) {
    await logCronRun(admin, 'payroll-draft', false, { month, year }, commissionRes.error)
    return NextResponse.json({ ok: false, error: commissionRes.error }, { status: 500 })
  }
  const { commissionByEmployee } = commissionRes

  const [employeesRes, existingRes] = await Promise.all([
    admin.from('employees').select('id, base_salary').eq('is_active', true),
    admin.from('payroll').select('employee_id').eq('month', month).eq('year', year),
  ])
  if (employeesRes.error) {
    await logCronRun(admin, 'payroll-draft', false, { month, year }, employeesRes.error.message)
    return NextResponse.json({ ok: false, error: employeesRes.error.message }, { status: 500 })
  }
  if (existingRes.error) {
    await logCronRun(admin, 'payroll-draft', false, { month, year }, existingRes.error.message)
    return NextResponse.json({ ok: false, error: existingRes.error.message }, { status: 500 })
  }

  const existingIds = new Set((existingRes.data || []).map((r: any) => r.employee_id))

  // Corrections owed for already-closed months ride along in this draft. Never
  // blocks the draft: a missing table (pre-migration) or a read failure simply
  // means no adjustments this run.
  // …on ONE payslip per employee: this draft only if it is their earliest
  // pending payslip after the last paid month (pickAdjustmentTarget).
  const placement = await loadAdjustmentPlacement(admin,
    ((employeesRes.data || []) as { id: string }[]).map(e => ({ employeeId: e.id, month, year })))
    .catch(() => ({ adjustmentFor: () => 0 }))

  // Ownership rewards earned for the month. Never blocks the draft — an
  // uncomputable month simply drafts without them and a later recalc fills
  // them in.
  const ownershipByEmployee = (await computeMonthlyOwnership(admin, month, year).catch(() => null)) ?? {}

  const drafts = (employeesRes.data || [])
    .filter((e: any) => !existingIds.has(e.id))
    .map((e: any) => ({
      employee: e,
      commission: Math.round(commissionByEmployee[e.id] || 0),
      adjustment: placement.adjustmentFor(e.id, month, year),
      ownership: Math.round(ownershipByEmployee[e.id] || 0),
      baseSalary: Number(e.base_salary) || 0,
    }))
    // Draft anyone with ANY component. The old `commission > 0` test silently
    // excluded support staff paid a fixed salary and no task commission — they
    // never appeared in payroll at all.
    .filter(({ commission, adjustment, ownership, baseSalary }) =>
      commission > 0 || adjustment !== 0 || ownership > 0 || baseSalary > 0)
    .map(({ employee, commission, adjustment, ownership, baseSalary }) => ({
      employee_id: employee.id,
      month,
      year,
      base_salary: baseSalary,
      commission_earned: commission,
      adjustment_earned: adjustment,
      ownership_earned: ownership,
      advances_deducted: 0,
      other_deductions: 0,
      net_salary: computeNet({ base: baseSalary, commission, adjustment, ownership }),
      status: 'pending' as const,
    }))

  if (drafts.length === 0) {
    await logCronRun(admin, 'payroll-draft', true, { month, year, drafted: 0 })
    return NextResponse.json({ ok: true, month, year, drafted: 0 })
  }

  // The advances. A failed read is not "no advances": a payslip drafted
  // without its deduction can never be given one, so nothing is drafted and
  // Generate on the Payroll screen still covers the month.
  const advances = await loadPendingAdvances(admin)
  if (!advances.ok) {
    const why = `Nothing was drafted: the pending advances could not be read (${advances.error}).`
    await logCronRun(admin, 'payroll-draft', false, { month, year }, why)
    return NextResponse.json({ ok: false, error: why }, { status: 500 })
  }
  const label = payslipLabel(month, year)
  const recoveries: EmployeeRecovery[] = []
  const rows = drafts.map(draft => {
    const theirs = advances.pending.filter(a => a.employee_id === draft.employee_id)
    const deducted = Math.min(
      pendingTotal(theirs),
      advanceRoom({ base: draft.base_salary, commission: draft.commission_earned, other: draft.other_deductions }),
    )
    if (!(deducted > 0)) return draft
    recoveries.push(recoveryFor(draft.employee_id, theirs, deducted, label))
    return {
      ...draft,
      advances_deducted: deducted,
      net_salary: computeNet({
        base: draft.base_salary, commission: draft.commission_earned, adjustment: draft.adjustment_earned,
        ownership: draft.ownership_earned, advances: deducted, other: draft.other_deductions,
      }),
    }
  })

  // Advances first, by checked updates only; put back if the payslips do not save.
  const applied = await applyAdvanceRecovery(admin, recoveries)
  if (!applied.ok) {
    const why = `Nothing was drafted. ${applied.error}`
    await logCronRun(admin, 'payroll-draft', false, { month, year }, why)
    return NextResponse.json({ ok: false, error: why }, { status: 500 })
  }

  const { data: inserted, error: insertErr } = await admin.from('payroll').insert(rows).select('id')
  if (insertErr) {
    const undo = await undoAdvanceRecovery(admin, recoveries)
    const why = undo ? `${insertErr.message}. ${undo}` : insertErr.message
    await logCronRun(admin, 'payroll-draft', false, { month, year }, why)
    return NextResponse.json({ ok: false, error: why }, { status: 500 })
  }
  // The repaid line for each part recovered. The balances are already right
  // without it, so a failure here is reported, not undone.
  const parts = await recordPartRecoveries(admin, recoveries)

  const count = inserted?.length || 0
  const withAdvance = recoveries.length
  // Awaited — loose work is cut off when a serverless function returns.
  await notifyAdmins({
    type: 'payroll_draft_created',
    title: `Payroll drafted for ${count} employee${count === 1 ? '' : 's'} — ${month}/${year}`,
    message: withAdvance
      ? `Review and mark paid in HR & Payroll. Pending advances were deducted on ${withAdvance} payslip${withAdvance === 1 ? '' : 's'}.`
      : 'Review and mark paid in HR & Payroll.',
    link: '/dashboard/payroll',
    sourceKey: `payroll_draft:${year}-${String(month).padStart(2, '0')}`,
  })

  const summary = {
    month, year, drafted: count, advancesDeducted: withAdvance,
    ...(parts.error ? { advanceNote: `The line that records a part recovered could not be written (${parts.error}). The balances are right.` } : {}),
  }
  await logCronRun(admin, 'payroll-draft', true, summary)
  return NextResponse.json({ ok: true, ...summary })
}
