import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  fetchAll: vi.fn(async (query: PromiseLike<unknown>) => await query),
  fetchAllIn: vi.fn(async (make: (ids: string[]) => PromiseLike<unknown>, ids: string[]) =>
    ids?.length ? await make(ids) : { data: [] }),
}))
let finalizedMonths = new Set<string>()
vi.mock('@/lib/payroll/compute', () => ({
  isMonthFinalized: async (_a: unknown, m: number, y: number) => finalizedMonths.has(`${y}-${m}`),
}))

import { recalcTaskEarnings } from './recalc'

type Data = Record<string, { data: unknown[] | null; error?: { message: string } | null }>
let tables: Data
const writes: { table: string; op: string; payload?: unknown; filters: Record<string, unknown> }[] = []

function admin() {
  return {
    from: (table: string) => {
      const filters: Record<string, unknown> = {}
      let op = 'select'
      let payload: unknown
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'gt', 'not', 'order']) chain[m] = () => chain
      chain.eq = (c: string, v: unknown) => { filters[c] = v; return chain }
      chain.in = (c: string, v: unknown) => { filters[c] = v; return chain }
      chain.upsert = (p: unknown) => { op = 'upsert'; payload = p; return chain }
      chain.delete = () => { op = 'delete'; return chain }
      chain.then = (resolve: (v: unknown) => unknown) => {
        if (op !== 'select') { writes.push({ table, op, payload, filters }); return resolve({ error: null }) }
        return resolve(tables[table] ?? { data: [] })
      }
      return chain
    },
  } as never
}

const baseTask = { client_id: 'c', service_id: 's', billing_amount_inr: 10000, quantity: 1, task_date: '2026-11-05', status: 'done', honor_contributions: null, deleted_at: null }

beforeEach(() => {
  finalizedMonths = new Set()
  writes.length = 0
  tables = {
    employees: { data: [{ id: 'a', performance_rating: 100 }, { id: 'b', performance_rating: 100 }] },
    contribution_groups: { data: [{ id: 'g', name: 'G', weight: 100 }] },
    parameters: { data: [{ id: 'p', group_id: 'g', weight: 1 }] },
    client_service_pricing: { data: [{ client_id: 'c', service_id: 's', commission_percentage: 50 }] },
    tasks: { data: [{ id: 't', ...baseTask }] },
    contributions: { data: [{ task_id: 't', employee_id: 'a', parameter_id: 'p', value: 1 }] },
    contribution_scores: { data: [] },
  }
})

describe('recalcTaskEarnings', () => {
  it('writes the engine result for a task with contributions', async () => {
    const res = await recalcTaskEarnings(admin(), ['t'])
    expect(res.ok).toBe(true)
    const up = writes.find(w => w.op === 'upsert')!.payload as { employee_id: string; earnings_inr: number }[]
    expect(up.map(r => [r.employee_id, r.earnings_inr])).toEqual([['a', 5000]])
  })

  it('deletes the scores of a task cancelled without honouring contributions', async () => {
    tables.tasks = { data: [{ id: 't', ...baseTask, status: 'cancelled', honor_contributions: false }] }
    tables.contribution_scores = { data: [{ task_id: 't', employee_id: 'a', score_percentage: 100, earnings_inr: 5000, is_manual_override: false }] }
    await recalcTaskEarnings(admin(), ['t'])
    expect(writes).toEqual([{ table: 'contribution_scores', op: 'delete', payload: undefined, filters: { task_id: 't' } }])
  })

  it('skips soft-deleted tasks and paid months entirely', async () => {
    tables.tasks = { data: [{ id: 't', ...baseTask, deleted_at: '2026-11-10' }, { id: 'u', ...baseTask, task_date: '2026-10-05' }] }
    finalizedMonths.add('2026-10')
    const res = await recalcTaskEarnings(admin(), ['t', 'u'])
    expect(res.ok && res.skippedFinalized).toBe(1)
    expect(writes).toEqual([])
  })

  it('a contribution-save correction may write a closed month', async () => {
    finalizedMonths.add('2026-11')
    await recalcTaskEarnings(admin(), ['t'], { allowClosed: true })
    expect(writes.some(w => w.op === 'upsert')).toBe(true)
  })

  it('removes the row of someone no longer on the task', async () => {
    tables.contribution_scores = { data: [
      { task_id: 't', employee_id: 'a', score_percentage: 50, earnings_inr: 2500, is_manual_override: false },
      { task_id: 't', employee_id: 'b', score_percentage: 50, earnings_inr: 2500, is_manual_override: false },
    ] }
    await recalcTaskEarnings(admin(), ['t'])
    const del = writes.find(w => w.op === 'delete')!
    expect(del.filters).toEqual({ task_id: 't', employee_id: ['b'] })
  })

  it('stops before writing anything when a read fails', async () => {
    tables.parameters = { data: null, error: { message: 'timeout' } }
    const res = await recalcTaskEarnings(admin(), ['t'])
    expect(res.ok).toBe(false)
    expect(writes).toEqual([])
  })

  it('never writes ₹0 over real earnings when the task has no value yet', async () => {
    tables.tasks = { data: [{ id: 't', ...baseTask, billing_amount_inr: 0 }] }
    tables.contribution_scores = { data: [{ task_id: 't', employee_id: 'a', score_percentage: 100, earnings_inr: 1000, is_manual_override: false }] }
    await recalcTaskEarnings(admin(), ['t'])
    expect(writes).toEqual([])
  })
})
