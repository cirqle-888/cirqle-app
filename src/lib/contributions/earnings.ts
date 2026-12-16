/**
 * Task earnings — the pure part of the ONE earnings calculation.
 *
 * Every path that stores contribution_scores.earnings_inr (contribution save,
 * task edit, Settings bulk recalc, payroll's month refresh, the contributions
 * page repair) goes through recalcTaskEarnings (./recalc.ts), which uses the
 * functions below. The entry panels may import these for their preview, but
 * the browser's figures are never stored.
 *
 *   work value  = billing_amount_inr, or (billing not filled in yet) the
 *                 pricing-matrix price × quantity × FX rate
 *   pool        = work value × commission % (matrix, else 50)
 *   tools       = deducted per the engine's group rule (calculateCommission)
 *   share       = the engine's contribution share
 *   rating      = the rating in force on the task date (ratingForTask)
 *   agreements  = applied last (resolveEarning), and taken OUT of the pool
 *                 first: the others split what is left (applyAgreementsFromPool)
 */
import { calculateCommission, type EngineContribution, type EngineGroup, type EngineParameter, type EngineTool } from '@/lib/calculations/commission'
import { ratingForTask } from '@/lib/calculations/performance-history'
import { round2 } from '@/lib/calculations/currency'
import { applyAgreementsFromPool, resolveEarning, type CommissionAgreement } from '@/lib/agreements/resolve-earning'

export interface EarningsTask {
  id: string
  client_id: string | null
  service_id: string | null
  billing_amount_inr: number | null
  quantity: number | null
  task_date: string | null
  status?: string | null
  honor_contributions?: boolean | null
  deleted_at?: string | null
}

export interface PricingRow {
  client_id: string
  service_id: string
  commission_percentage: number | null
  price?: number | null
  currency?: string | null
}

export interface EarningsRef {
  employees: { id: string; performance_rating: number | null }[]
  /** ALL groups/parameters/tools, archived included: archiving changes what
   *  the entry form offers, never what was already earned. */
  groups: (EngineGroup & { is_active?: boolean | null })[]
  parameters: EngineParameter[]
  tools: (EngineTool & { is_active?: boolean | null })[]
  toolServices: { tool_id: string; service_id: string }[]
  groupServices: { group_id: string; service_id: string }[]
  pricing: PricingRow[]
  history: { employee_id: string; effective_from: string; performance_rating: number }[]
  rates: Record<string, number>
  agreements: CommissionAgreement[]
}

export interface ComputedScore {
  employeeId: string
  scorePercentage: number
  earnings: number
  earning_source: 'contribution' | 'agreement' | 'manual_override'
  agreement_id: string | null
}

/** Cancelled with "do not pay contributions", or in the bin: earns nothing. */
export function taskEarnsNothing(task: Pick<EarningsTask, 'status' | 'honor_contributions' | 'deleted_at'>): boolean {
  if (task.deleted_at) return true
  return task.status === 'cancelled' && task.honor_contributions === false
}

export function findPricing(pricing: PricingRow[], clientId: string | null, serviceId: string | null): PricingRow | undefined {
  if (!clientId || !serviceId) return undefined
  return pricing.find(p => p.client_id === clientId && p.service_id === serviceId)
}

export function commissionPct(pricing: PricingRow | undefined): number {
  return pricing?.commission_percentage ?? 50
}

/** Billing in INR, or — while billing is not filled in — matrix price × quantity × rate. */
export function taskWorkValueInr(
  billingInr: number | null | undefined,
  quantity: number | null | undefined,
  pricing: PricingRow | undefined,
  rates: Record<string, number>,
): number {
  const billing = Number(billingInr) || 0
  if (billing !== 0 || !pricing?.price) return billing
  const qty = Number(quantity) || 1
  return Number(pricing.price) * qty * (rates[pricing.currency || 'INR'] || 1)
}

/** Groups, parameters and tools that apply to the task's service. */
function scopeForService(serviceId: string | null, ref: EarningsRef) {
  const linkedGroupIds = ref.groupServices.filter(gs => gs.service_id === serviceId).map(gs => gs.group_id)
  const groups = linkedGroupIds.length > 0 ? ref.groups.filter(g => linkedGroupIds.includes(g.id)) : ref.groups
  const parameters = ref.parameters.filter(p => groups.some(g => g.id === p.group_id))
  const linkedToolIds = ref.toolServices.filter(ts => ts.service_id === serviceId).map(ts => ts.tool_id)
  const tools = ref.tools.filter(t => linkedToolIds.length > 0 ? linkedToolIds.includes(t.id) : true)
  return { groups, parameters, tools }
}

/**
 * Scores and earnings for a task that has raw contributions. Rows whose
 * employee is missing (unassigned slots) are ignored, so they never dilute the
 * real contributors' share. Earnings are rounded to paise and any rounding
 * remainder goes to the largest share, so the rows add up exactly.
 */
export function computeTaskScores(
  task: EarningsTask,
  contributions: EngineContribution[],
  usedToolIds: Set<string>,
  ref: EarningsRef,
): { scores: ComputedScore[]; workValue: number } {
  const pricing = findPricing(ref.pricing, task.client_id, task.service_id)
  const workValue = taskWorkValueInr(task.billing_amount_inr, task.quantity, pricing, ref.rates)
  const { groups, parameters, tools } = scopeForService(task.service_id, ref)

  const result = calculateCommission({
    taskId: task.id,
    billingAmountINR: workValue,
    serviceCommissionPct: commissionPct(pricing),
    employees: ref.employees.map(e => ({
      id: e.id,
      performance_rating: ratingForTask(e.id, task.task_date, ref.history, e.performance_rating),
    })),
    groups,
    parameters,
    toolsUsed: tools.map(t => ({ tool: t, used: usedToolIds.has(t.id) })),
    contributions: contributions.filter(c => !!c.employee_id),
  })

  // Round each share, then hand the rounding remainder to the largest one.
  const rounded = result.employeeEarnings.map(e => round2(e.earnings))
  const remainder = round2(round2(result.employeeEarnings.reduce((s, e) => s + e.earnings, 0)) - rounded.reduce((s, v) => s + v, 0))
  if (remainder !== 0 && rounded.length > 0) {
    const largest = rounded.indexOf(Math.max(...rounded))
    rounded[largest] = round2(rounded[largest] + remainder)
  }

  const pool = Math.max(0, result.remainingPool)
  const resolvedRows = result.employeeEarnings.map((e, i) => {
    const resolved = resolveEarning({
      employeeId: e.employeeId,
      taskDate: task.task_date ?? '',
      clientId: task.client_id,
      serviceId: task.service_id,
      normalEarning: rounded[i],
      isManualOverride: false,
      agreements: ref.agreements,
      billingAmountInr: workValue,
      remainingPool: pool,
      rates: ref.rates,
    })
    return { scorePercentage: e.scorePercentage, normalEarning: rounded[i], resolved }
  })
  // Agreement pay is taken out of the pool first; the rest is split among the others.
  const paid = applyAgreementsFromPool(resolvedRows, pool)
  const scores = result.employeeEarnings.map((e, i) => ({
    employeeId: e.employeeId,
    scorePercentage: e.scorePercentage,
    earnings: paid[i],
    earning_source: resolvedRows[i].resolved.earning_source,
    agreement_id: resolvedRows[i].resolved.agreement_id,
  }))
  return { scores, workValue }
}

/**
 * Earnings for a score row on a task WITHOUT raw contributions (e.g. a score %
 * import). Without contributions the engine cannot tell which groups were
 * active, so every ticked tool is deducted as a flat % of the pool (capped at
 * 100%). Same work value, commission and rating rule as computeTaskScores.
 */
export function computeScoreOnlyEarning(
  task: EarningsTask,
  employeeId: string,
  scorePercentage: number,
  usedToolIds: Set<string>,
  ref: EarningsRef,
): ComputedScore {
  const pricing = findPricing(ref.pricing, task.client_id, task.service_id)
  const workValue = taskWorkValueInr(task.billing_amount_inr, task.quantity, pricing, ref.rates)
  const toolPct = Math.min(100, ref.tools
    .filter(t => usedToolIds.has(t.id))
    .reduce((s, t) => s + (Number(t.fixed_percentage) || 0), 0))
  const remainingPool = workValue * commissionPct(pricing) / 100 * (1 - toolPct / 100)
  const emp = ref.employees.find(e => e.id === employeeId)
  const rating = ratingForTask(employeeId, task.task_date, ref.history, emp?.performance_rating)
  const resolved = resolveEarning({
    employeeId,
    taskDate: task.task_date ?? '',
    clientId: task.client_id,
    serviceId: task.service_id,
    normalEarning: round2(remainingPool * (scorePercentage / 100) * (rating / 100)),
    isManualOverride: false,
    agreements: ref.agreements,
    billingAmountInr: workValue,
    remainingPool,
    rates: ref.rates,
  })
  return {
    employeeId,
    scorePercentage,
    earnings: resolved.earnings_inr,
    earning_source: resolved.earning_source,
    agreement_id: resolved.agreement_id,
  }
}

export interface StoredScore {
  employee_id: string | null
  score_percentage: number | null
  earnings_inr: number | null
  is_manual_override: boolean | null
  earning_source?: string | null
  agreement_id?: string | null
}

export interface ScoreUpsert {
  task_id: string
  employee_id: string
  score_percentage: number
  earnings_inr: number
  earning_source: string
  agreement_id: string | null
  is_manual_override?: boolean
  previous_earnings?: number
  recalculated_at?: string
  recalculated_by?: string | null
}

/**
 * What to write for one task: upsert rows that are new or changed, and delete
 * computed rows for people who no longer have a share. Manual overrides are
 * never touched. With `removeStale` false (score-only tasks) nothing is deleted.
 */
export function planScoreWrites(
  taskId: string,
  computed: ComputedScore[],
  stored: StoredScore[],
  opts: { userId?: string | null; removeStale: boolean },
): { upserts: ScoreUpsert[]; deleteEmployeeIds: string[] } {
  const byEmp = new Map(stored.filter(s => s.employee_id).map(s => [s.employee_id as string, s]))
  const upserts: ScoreUpsert[] = []
  for (const c of computed) {
    const old = byEmp.get(c.employeeId)
    if (old?.is_manual_override) continue
    const row: ScoreUpsert = {
      task_id: taskId,
      employee_id: c.employeeId,
      score_percentage: c.scorePercentage,
      earnings_inr: c.earnings,
      earning_source: c.earning_source,
      agreement_id: c.agreement_id,
      // On every row, not only new ones. Rows saved together must name the
      // same columns: one that a row leaves out is written as empty for that
      // row, and this column may not be empty. A new person and a changed one
      // in the same save used to fail with "null value in column
      // is_manual_override". Overrides never reach here (skipped above).
      is_manual_override: false,
    }
    if (!old) {
      upserts.push(row)
      continue
    }
    const changed =
      Math.abs((old.earnings_inr || 0) - c.earnings) > 0.01 ||
      Math.abs((old.score_percentage || 0) - c.scorePercentage) > 0.01 ||
      (old.earning_source ?? null) !== c.earning_source ||
      (old.agreement_id ?? null) !== c.agreement_id
    if (changed) {
      upserts.push({
        ...row,
        previous_earnings: old.earnings_inr || 0,
        recalculated_at: new Date().toISOString(),
        recalculated_by: opts.userId ?? null,
      })
    }
  }
  const keep = new Set(computed.map(c => c.employeeId))
  const deleteEmployeeIds = opts.removeStale
    ? stored
      .filter(s => s.employee_id && !s.is_manual_override && !keep.has(s.employee_id))
      .map(s => s.employee_id as string)
    : []
  return { upserts, deleteEmployeeIds }
}
