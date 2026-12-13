import { round2 } from '@/lib/calculations/currency'

export interface CommissionAgreement {
  id: string
  employee_id: string
  client_id: string | null
  service_id: string | null
  agreement_type: 'fixed_per_task' | 'percentage_of_billing' | 'percentage_of_pool'
  agreement_value: number
  currency: string
  effective_from: string
  effective_to: string | null
  is_active: boolean
  notes?: string | null
  created_at: string
}

export interface ResolveEarningParams {
  employeeId: string
  taskDate: string
  clientId: string | null
  serviceId: string | null
  normalEarning: number
  isManualOverride: boolean
  agreements: CommissionAgreement[]
  billingAmountInr: number
  remainingPool: number
  rates?: Record<string, number>
}

export interface ResolvedEarning {
  earnings_inr: number
  earning_source: 'contribution' | 'agreement' | 'manual_override'
  agreement_id: string | null
}

// Agreement earnings are money, so they round exactly like every other money
// path. The local implementation this replaced omitted the Number.EPSILON
// nudge, so values sitting just under a half-paisa boundary (1.005, 1.015 …)
// rounded DOWN here and UP everywhere else — a one-paisa drift between an
// employee's agreement earning and the same figure recomputed elsewhere.
// round2.test.ts guards against re-introducing a local copy.
const r2 = round2

export function resolveEarning(params: ResolveEarningParams): ResolvedEarning {
  const {
    employeeId,
    taskDate,
    clientId,
    serviceId,
    normalEarning,
    isManualOverride,
    agreements,
    billingAmountInr,
    remainingPool,
    rates = { INR: 1 }
  } = params

  if (isManualOverride) {
    return {
      earnings_inr: normalEarning,
      earning_source: 'manual_override',
      agreement_id: null
    }
  }

  // 1. Filter matching agreements for this employee and task context
  const activeAgreements = agreements.filter(a => {
    if (a.employee_id !== employeeId) return false
    if (!a.is_active) return false
    
    if (a.client_id && a.client_id !== clientId) return false
    if (a.service_id && a.service_id !== serviceId) return false
    
    if (a.effective_from > taskDate) return false
    if (a.effective_to && a.effective_to < taskDate) return false
    
    return true
  })

  if (activeAgreements.length === 0) {
    return {
      earnings_inr: normalEarning,
      earning_source: 'contribution',
      agreement_id: null
    }
  }

  // 2. Find the most specific agreement
  // Rank 1: Exact (client_id set, service_id set)
  // Rank 2: Client-wide (client_id set, service_id null)
  // Rank 3: Service-wide (client_id null, service_id set)
  // Rank 4: Global (client_id null, service_id null)
  const ranked = activeAgreements.map(a => {
    let rank = 4
    if (a.client_id && a.service_id) rank = 1
    else if (a.client_id && !a.service_id) rank = 2
    else if (!a.client_id && a.service_id) rank = 3

    return { ...a, rank }
  })

  // Sort by rank ascending, then by most recent effective_from descending, then created_at descending
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank
    if (a.effective_from !== b.effective_from) {
      return a.effective_from > b.effective_from ? -1 : 1
    }
    return a.created_at > b.created_at ? -1 : 1
  })

  const bestMatch = ranked[0]
  let calculatedEarning = 0

  if (bestMatch.agreement_type === 'fixed_per_task') {
    const rate = rates[bestMatch.currency] || 1
    calculatedEarning = Number(bestMatch.agreement_value) * rate
  } else if (bestMatch.agreement_type === 'percentage_of_billing') {
    const safePct = Math.min(100, Number(bestMatch.agreement_value))
    calculatedEarning = billingAmountInr * (safePct / 100)
  } else if (bestMatch.agreement_type === 'percentage_of_pool') {
    const safePct = Math.min(100, Number(bestMatch.agreement_value))
    calculatedEarning = remainingPool * (safePct / 100)
  }

  return {
    earnings_inr: r2(calculatedEarning),
    earning_source: 'agreement',
    agreement_id: bestMatch.id
  }
}

export interface PoolShareRow {
  /** The employee's normalised share of the pool (0–100), before rating. */
  scorePercentage: number
  /** What the contribution formula pays this employee (pool × share × rating). */
  normalEarning: number
  /** resolveEarning's answer for this employee. */
  resolved: ResolvedEarning
}

/**
 * Agreement pay comes OUT of the task's pool first (owner decision 2026-12-13).
 *
 *   1. Every agreement holder gets their agreement figure. If those figures add
 *      up to more than the pool, they are scaled down to fit it.
 *   2. What is left of the pool goes to the other contributors, in proportion
 *      to their shares (and still times their rating), so the task never pays
 *      out more than its pool.
 *
 * Example: pool ₹1,000. A (50%, agreement ₹100) gets ₹100. B (50%, rating
 * 100) gets the remaining ₹900. Without contributors left over, the rest of the
 * pool stays with the company. Manual overrides are not passed in here.
 *
 * Returns the earnings per row, in the same order, rounded to paise.
 */
export function applyAgreementsFromPool(rows: PoolShareRow[], pool: number): number[] {
  const safePool = Math.max(0, pool)
  const isAgr = rows.map(r => r.resolved.earning_source === 'agreement')
  if (!isAgr.some(Boolean)) return rows.map(r => r.resolved.earnings_inr)

  const agreed = rows.reduce((s, r, i) => s + (isAgr[i] ? Math.max(0, r.resolved.earnings_inr) : 0), 0)
  const agrScale = agreed > safePool && agreed > 0 ? safePool / agreed : 1
  const agreedPaid = agreed * agrScale
  const left = Math.max(0, safePool - agreedPaid)

  const otherShare = rows.reduce((s, r, i) => s + (isAgr[i] ? 0 : Math.max(0, r.scorePercentage)), 0)
  // normalEarning = pool × share/100 × rating; re-base it on what is left,
  // split among the other contributors only.
  const otherScale = otherShare > 0 && safePool > 0 ? (left / safePool) * (100 / otherShare) : 0

  return rows.map((r, i) => isAgr[i]
    ? r2(Math.max(0, r.resolved.earnings_inr) * agrScale)
    : r2(r.normalEarning * otherScale))
}
