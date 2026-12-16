import { describe, it, expect } from 'vitest'
import {
  computeScoreOnlyEarning, computeTaskScores, planScoreWrites, taskEarnsNothing, taskWorkValueInr,
  type EarningsRef, type EarningsTask,
} from './earnings'
import { ratingForTask } from '@/lib/calculations/performance-history'

const D = { id: 'gD', name: 'Design', weight: 50 }
const V = { id: 'gV', name: 'Variable', weight: 50 }

function ref(over: Partial<EarningsRef> = {}): EarningsRef {
  return {
    employees: [{ id: 'a', performance_rating: 100 }, { id: 'b', performance_rating: 100 }],
    groups: [D, V],
    parameters: [{ id: 'p1', group_id: 'gD', weight: 1 }, { id: 'p2', group_id: 'gD', weight: 1 }, { id: 'p3', group_id: 'gV', weight: 1 }],
    tools: [],
    toolServices: [],
    groupServices: [],
    pricing: [{ client_id: 'c', service_id: 's', commission_percentage: 50, price: 500, currency: 'INR' }],
    history: [],
    rates: { INR: 1 },
    agreements: [],
    ...over,
  }
}

const task = (over: Partial<EarningsTask> = {}): EarningsTask => ({
  id: 't', client_id: 'c', service_id: 's', billing_amount_inr: 10000, quantity: 1,
  task_date: '2026-11-05', status: 'done', honor_contributions: null, deleted_at: null, ...over,
})

describe('work value', () => {
  it('uses billing, else matrix price × quantity × rate (SIMP-02)', () => {
    const pricing = { client_id: 'c', service_id: 's', commission_percentage: 50, price: 500, currency: 'USD' }
    expect(taskWorkValueInr(20000, 4, pricing, { INR: 1, USD: 80 })).toBe(20000)
    expect(taskWorkValueInr(0, 4, pricing, { INR: 1, USD: 80 })).toBe(160000)
    expect(taskWorkValueInr(0, 4, undefined, { INR: 1 })).toBe(0)
  })

  it('a zero-billing task is valued from the matrix in the stored earnings', () => {
    const { scores } = computeTaskScores(task({ billing_amount_inr: 0, quantity: 4 }),
      [{ employee_id: 'a', parameter_id: 'p1', value: 1 }], new Set(), ref())
    // 500 × 4 = 2,000 work value, pool 50% = 1,000
    expect(scores[0].earnings).toBe(1000)
  })
})

describe('rating on the task date', () => {
  it('uses the history row in force on the task date, not the current profile', () => {
    const r = ref({
      employees: [{ id: 'a', performance_rating: 90 }],
      history: [
        { employee_id: 'a', effective_from: '2026-11-15', performance_rating: 90 },
        { employee_id: 'a', effective_from: '2026-01-01', performance_rating: 70 },
      ],
    })
    const { scores } = computeTaskScores(task({ billing_amount_inr: 10000 }),
      [{ employee_id: 'a', parameter_id: 'p1', value: 1 }], new Set(), r)
    expect(scores[0].earnings).toBe(3500)   // 5,000 × 70%
  })

  it('a missing rating means 100; a deliberate 0 stays 0', () => {
    expect(ratingForTask('a', '2026-11-05', [], null)).toBe(100)
    expect(ratingForTask('a', '2026-11-05', [], 0)).toBe(0)
  })
})

describe('computeTaskScores', () => {
  it('unassigned slots (no employee) do not dilute the real contributor', () => {
    const { scores } = computeTaskScores(task(),
      [{ employee_id: null, parameter_id: 'p1', value: 1 }, { employee_id: 'a', parameter_id: 'p1', value: 1 }],
      new Set(), ref())
    expect(scores).toHaveLength(1)
    expect(scores[0].earnings).toBe(5000)
  })

  it('archived parameters still count for work already scored', () => {
    // p2 is archived — the ref keeps it, so A and B keep 50/50.
    const { scores } = computeTaskScores(task(),
      [{ employee_id: 'a', parameter_id: 'p1', value: 1 }, { employee_id: 'b', parameter_id: 'p2', value: 1 }],
      new Set(), ref())
    expect(scores.map(s => s.earnings)).toEqual([2500, 2500])
  })

  it('rounding remainder goes to the largest share so rows add up to the pool', () => {
    const r = ref({ employees: [{ id: 'a', performance_rating: 100 }, { id: 'b', performance_rating: 100 }, { id: 'c', performance_rating: 100 }] })
    const { scores } = computeTaskScores(task(),
      ['a', 'b', 'c'].map(e => ({ employee_id: e, parameter_id: 'p1', value: 1 })), new Set(), r)
    expect(scores.reduce((s, x) => s + x.earnings, 0)).toBeCloseTo(5000, 6)
  })

  it('a tool larger than its group portion is capped and never eats the other group', () => {
    const r = ref({ tools: [{ id: 'tool', name: 'T', group_id: 'gD', fixed_percentage: 60 }] })
    const { scores } = computeTaskScores(task(),
      [{ employee_id: 'a', parameter_id: 'p1', value: 1 }, { employee_id: 'b', parameter_id: 'p3', value: 1 }],
      new Set(['tool']), r)
    const byEmp = Object.fromEntries(scores.map(s => [s.employeeId, s.earnings]))
    expect(byEmp.a).toBe(0)
    expect(byEmp.b).toBe(2500)
  })
})

describe('score-only rows', () => {
  it('reprice with pool × tools × score × rating on the task date', () => {
    const r = ref({ tools: [{ id: 'tool', name: 'T', group_id: null, fixed_percentage: 10 }] })
    const s = computeScoreOnlyEarning(task(), 'a', 40, new Set(['tool']), r)
    expect(s.earnings).toBe(1800)  // 5,000 × 90% × 40%
  })
})

describe('taskEarnsNothing', () => {
  it('cancelled without honouring contributions, or deleted, earns nothing', () => {
    expect(taskEarnsNothing({ status: 'cancelled', honor_contributions: false, deleted_at: null })).toBe(true)
    expect(taskEarnsNothing({ status: 'cancelled', honor_contributions: true, deleted_at: null })).toBe(false)
    expect(taskEarnsNothing({ status: 'done', honor_contributions: null, deleted_at: '2026-11-01' })).toBe(true)
    expect(taskEarnsNothing({ status: 'done', honor_contributions: null, deleted_at: null })).toBe(false)
  })
})

describe('planScoreWrites', () => {
  const c = (employeeId: string, earnings: number, scorePercentage = 50) =>
    ({ employeeId, scorePercentage, earnings, earning_source: 'contribution' as const, agreement_id: null })

  it('deletes the row of someone no longer on the task (no 150% payouts)', () => {
    const plan = planScoreWrites('t', [c('a', 5000, 100)], [
      { employee_id: 'a', score_percentage: 50, earnings_inr: 2500, is_manual_override: false, earning_source: 'contribution', agreement_id: null },
      { employee_id: 'b', score_percentage: 50, earnings_inr: 2500, is_manual_override: false, earning_source: 'contribution', agreement_id: null },
    ], { removeStale: true })
    expect(plan.upserts.map(u => [u.employee_id, u.earnings_inr])).toEqual([['a', 5000]])
    expect(plan.deleteEmployeeIds).toEqual(['b'])
  })

  it('never touches a manual override and writes nothing when unchanged', () => {
    const plan = planScoreWrites('t', [c('a', 2500), c('b', 2500)], [
      { employee_id: 'a', score_percentage: 80, earnings_inr: 999, is_manual_override: true },
      { employee_id: 'b', score_percentage: 50, earnings_inr: 2500, is_manual_override: false, earning_source: 'contribution', agreement_id: null },
    ], { removeStale: true })
    expect(plan.upserts).toEqual([])
    expect(plan.deleteEmployeeIds).toEqual([])
  })

  it('a new person and a changed one saved together both say they are not overrides', () => {
    // Rows saved in one go must name the same columns: a column one row leaves
    // out is written as empty for it, and is_manual_override may not be empty.
    const plan = planScoreWrites('t', [c('a', 2000, 50), c('b', 2000, 50)], [
      { employee_id: 'a', score_percentage: 100, earnings_inr: 4000, is_manual_override: false, earning_source: 'contribution', agreement_id: null },
    ], { removeStale: true })
    expect(plan.upserts.map(u => u.employee_id)).toEqual(['a', 'b'])
    expect(plan.upserts.every(u => u.is_manual_override === false)).toBe(true)
  })
})
