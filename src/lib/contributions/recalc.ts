/**
 * recalcTaskEarnings — the ONE server-side writer of computed task earnings.
 *
 * Used by: contribution save, task edit (recalcTaskCommissions), Settings bulk
 * recalc (/api/recalc-commissions), payroll's refreshMonthStoredEarnings and
 * the contributions page repair. The browser never supplies earnings.
 *
 * Per task:
 *   • soft-deleted                         → skipped (payroll ignores it)
 *   • cancelled, contributions not honoured → every score row deleted
 *   • has raw contributions                → engine result upserted, rows of
 *                                            people no longer on it deleted
 *   • score rows only (imports)            → score% rows re-priced, kept
 *   • manual overrides                     → never touched
 *   • no work value (billing 0, no matrix price) while stored earnings are
 *     non-zero                             → left alone (we cannot value it)
 *
 * Every read is checked: a failed read stops the run before anything is
 * written, because an empty result would be written as ₹0.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { isMonthFinalized } from '@/lib/payroll/compute'
import type { CommissionAgreement } from '@/lib/agreements/resolve-earning'
import {
  computeScoreOnlyEarning, computeTaskScores, findPricing, planScoreWrites, taskEarnsNothing, taskWorkValueInr,
  type ComputedScore, type EarningsRef, type EarningsTask, type ScoreUpsert, type StoredScore,
} from './earnings'

export type RecalcResult =
  | { ok: true; processed: number; updated: number; deleted: number; skippedFinalized: number; changedMonths: string[] }
  | { ok: false; error: string }

interface StoredScoreRow extends StoredScore { task_id: string }
interface ContribRow { task_id: string; employee_id: string | null; parameter_id: string; value: number }

const TASK_COLUMNS = 'id, client_id, service_id, billing_amount_inr, quantity, task_date, status, honor_contributions, deleted_at'

/** Reference data for the calculation. Errors are returned, never swallowed. */
export async function loadEarningsRef(admin: SupabaseClient): Promise<{ ok: true; ref: EarningsRef } | { ok: false; error: string }> {
  const [emp, groups, params, tools, toolSvc, groupSvc, pricing, history, rates, agreements] = await Promise.all([
    fetchAll(admin.from('employees').select('id, performance_rating').order('id')),
    // No is_active filter on groups / parameters / tools: archiving one must
    // not re-split or re-price work that was already scored.
    admin.from('contribution_groups').select('id, name, weight, is_active'),
    fetchAll(admin.from('parameters').select('id, group_id, weight').order('id')),
    admin.from('tools').select('id, name, group_id, fixed_percentage, is_active'),
    fetchAll(admin.from('tool_services').select('tool_id, service_id').order('tool_id')),
    fetchAll(admin.from('group_services').select('group_id, service_id').order('group_id')),
    // HISTORICAL READER CONTRACT — DELIBERATE: no is_active filter.
    // is_active governs what may be SOLD, never what was EARNED — filtering
    // here would reprice every past task on a deactivated pair.
    fetchAll(admin.from('client_service_pricing').select('client_id, service_id, commission_percentage, price, currency').order('client_id').order('service_id')),
    fetchAll(admin.from('employee_performance_history').select('employee_id, effective_from, performance_rating').order('effective_from', { ascending: false })),
    admin.from('exchange_rates').select('currency, rate_to_inr'),
    admin.from('employee_commission_agreements').select('*').eq('is_active', true),
  ])
  const failed = [emp, groups, params, tools, toolSvc, groupSvc, pricing, history, rates, agreements]
    .find(r => r.error)
  if (failed) return { ok: false, error: `Could not read earnings settings: ${failed.error?.message ?? 'unknown error'}` }

  const rateMap: Record<string, number> = { INR: 1 }
  for (const r of (rates.data ?? []) as { currency: string; rate_to_inr: number }[]) rateMap[r.currency] = Number(r.rate_to_inr) || 1

  return {
    ok: true,
    ref: {
      employees: emp.data as EarningsRef['employees'],
      groups: (groups.data ?? []) as EarningsRef['groups'],
      parameters: params.data as EarningsRef['parameters'],
      tools: (tools.data ?? []) as EarningsRef['tools'],
      toolServices: toolSvc.data as EarningsRef['toolServices'],
      groupServices: groupSvc.data as EarningsRef['groupServices'],
      pricing: pricing.data as EarningsRef['pricing'],
      history: history.data as EarningsRef['history'],
      rates: rateMap,
      agreements: (agreements.data ?? []) as CommissionAgreement[],
    },
  }
}

export async function recalcTaskEarnings(
  admin: SupabaseClient,
  taskIds: string[],
  opts: {
    userId?: string | null
    /** Contribution save only: a closed month is corrected (the caller queues
     *  the payroll adjustment). Every other caller leaves closed months alone. */
    allowClosed?: boolean
  } = {},
): Promise<RecalcResult> {
  if (taskIds.length === 0) return { ok: true, processed: 0, updated: 0, deleted: 0, skippedFinalized: 0, changedMonths: [] }

  const tasksRes = await fetchAllIn(ids => admin.from('tasks').select(TASK_COLUMNS).in('id', ids).order('id'), taskIds)
  if (tasksRes.error) return { ok: false, error: tasksRes.error.message ?? 'Could not read tasks' }
  const allTasks = tasksRes.data as EarningsTask[]

  // HISTORICAL EARNINGS PROTECTION — a paid or locked month is never
  // rewritten (except by an explicit contribution-save correction). A task
  // with an unreadable date cannot be proven safe, so it is skipped.
  const monthOf = (t: EarningsTask) => String(t.task_date ?? '').slice(0, 7)
  const finalized = new Set<string>()
  for (const key of new Set(allTasks.map(monthOf))) {
    const [y, m] = key.split('-').map(Number)
    if (!/^\d{4}-\d{2}$/.test(key) || (!opts.allowClosed && await isMonthFinalized(admin, m, y))) finalized.add(key)
  }
  const tasks = allTasks.filter(t => !finalized.has(monthOf(t)) && !t.deleted_at)
  const skippedFinalized = allTasks.filter(t => finalized.has(monthOf(t))).length
  if (tasks.length === 0) return { ok: true, processed: 0, updated: 0, deleted: 0, skippedFinalized, changedMonths: [] }

  const ids = tasks.map(t => t.id)
  const [contribRes, toolRes, scoreRes] = await Promise.all([
    fetchAllIn(c => admin.from('contributions').select('task_id, employee_id, parameter_id, value').in('task_id', c).gt('value', 0).not('employee_id', 'is', null).order('task_id'), ids),
    fetchAllIn(c => admin.from('task_tools').select('task_id, tool_id').in('task_id', c).order('task_id'), ids),
    fetchAllIn(c => admin.from('contribution_scores').select('task_id, employee_id, score_percentage, earnings_inr, is_manual_override, earning_source, agreement_id').in('task_id', c).order('task_id'), ids),
  ])
  const readErr = contribRes.error ?? toolRes.error ?? scoreRes.error
  if (readErr) return { ok: false, error: readErr.message ?? 'Could not read contributions' }

  const loaded = await loadEarningsRef(admin)
  if (!loaded.ok) return loaded
  const ref = loaded.ref

  const group = <T extends { task_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>()
    for (const r of rows) m.set(r.task_id, [...(m.get(r.task_id) ?? []), r])
    return m
  }
  const contribsByTask = group(contribRes.data as ContribRow[])
  const toolsByTask = group(toolRes.data as { task_id: string; tool_id: string }[])
  const scoresByTask = group(scoreRes.data as StoredScoreRow[])

  const upserts: ScoreUpsert[] = []
  const deletes: { taskId: string; employeeIds: string[] | 'all' }[] = []
  const changedMonths = new Set<string>()

  for (const task of tasks) {
    const stored = scoresByTask.get(task.id) ?? []
    if (taskEarnsNothing(task)) {
      if (stored.length) { deletes.push({ taskId: task.id, employeeIds: 'all' }); changedMonths.add(monthOf(task)) }
      continue
    }
    const usedTools = new Set((toolsByTask.get(task.id) ?? []).map(t => t.tool_id))
    const contribs = contribsByTask.get(task.id) ?? []

    let computed: ComputedScore[]
    let workValue: number
    if (contribs.length > 0) {
      ({ scores: computed, workValue } = computeTaskScores(task, contribs, usedTools, ref))
    } else {
      // Score-only task: re-price rows with a score %; earnings-only imports
      // (score 0) and overrides are left exactly as they are.
      computed = stored
        .filter(s => s.employee_id && (s.score_percentage ?? 0) > 0 && !s.is_manual_override)
        .map(s => computeScoreOnlyEarning(task, s.employee_id as string, Number(s.score_percentage), usedTools, ref))
      workValue = taskWorkValueInr(task.billing_amount_inr, task.quantity, findPricing(ref.pricing, task.client_id, task.service_id), ref.rates)
    }

    // Never write ₹0 over real earnings just because the task has no value yet.
    const storedComputedTotal = stored.filter(s => !s.is_manual_override).reduce((a, s) => a + (s.earnings_inr || 0), 0)
    if (workValue === 0 && storedComputedTotal > 0) continue

    const plan = planScoreWrites(task.id, computed, stored, { userId: opts.userId, removeStale: contribs.length > 0 })
    upserts.push(...plan.upserts)
    if (plan.deleteEmployeeIds.length) deletes.push({ taskId: task.id, employeeIds: plan.deleteEmployeeIds })
    if (plan.upserts.length || plan.deleteEmployeeIds.length) changedMonths.add(monthOf(task))
  }

  for (let i = 0; i < upserts.length; i += 500) {
    const { error: upsertErr } = await admin
      .from('contribution_scores').upsert(upserts.slice(i, i + 500), { onConflict: 'task_id,employee_id' })
    if (upsertErr) return { ok: false, error: `Failed to save recalculated earnings: ${upsertErr.message}` }
  }
  let deleted = 0
  for (const d of deletes) {
    let q = admin.from('contribution_scores').delete().eq('task_id', d.taskId)
    if (d.employeeIds !== 'all') q = q.in('employee_id', d.employeeIds)
    const { error: deleteErr } = await q
    if (deleteErr) return { ok: false, error: `Failed to remove old scores: ${deleteErr.message}` }
    deleted++
  }

  return { ok: true, processed: tasks.length, updated: upserts.length, deleted, skippedFinalized, changedMonths: [...changedMonths] }
}
