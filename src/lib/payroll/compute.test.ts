import { describe, it, expect, vi, beforeEach } from 'vitest'
import { refreshMonthStoredEarnings } from './compute'

vi.mock('@/lib/supabase/server', () => ({
  fetchAll: vi.fn(async (query) => await query),
  fetchAllIn: vi.fn(async () => ({ data: [] })),
}))

// The payroll refresh must use the SAME calculation as contribution save,
// task edit and the Settings recalc — recalcTaskEarnings. Its maths is covered
// in lib/contributions/earnings.test.ts; here we check the wiring.
const recalcCalls: { taskIds: string[]; opts: unknown }[] = []
vi.mock('@/lib/contributions/recalc', () => ({
  recalcTaskEarnings: vi.fn(async (_admin: unknown, taskIds: string[], opts: unknown) => {
    recalcCalls.push({ taskIds, opts })
    return { ok: true, processed: taskIds.length, updated: 2, deleted: 1, skippedFinalized: 0, changedMonths: [] }
  }),
}))

function createMockAdmin(dataMap: Record<string, { data: unknown[] }>) {
  return {
    from: vi.fn((table: string) => {
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'gte', 'lt', 'is', 'in', 'eq', 'order', 'limit']) chain[m] = vi.fn(() => chain)
      chain.then = (resolve: (v: unknown) => unknown) => resolve(dataMap[table] || { data: [] })
      return chain
    }),
  } as never
}

beforeEach(() => { recalcCalls.length = 0 })

describe('refreshMonthStoredEarnings', () => {
  it('recalculates every task of the month through recalcTaskEarnings', async () => {
    const admin = createMockAdmin({
      payroll: { data: [] },
      period_locks: { data: [] },
      tasks: { data: [{ id: 't1' }, { id: 't2' }] },
    })
    const res = await refreshMonthStoredEarnings(admin, '2026-01-01', '2026-02-01')
    expect(recalcCalls).toEqual([{ taskIds: ['t1', 't2'], opts: { allowClosed: undefined } }])
    expect(res.refreshed).toBe(3)
  })

  it('leaves a paid month alone', async () => {
    const admin = createMockAdmin({
      payroll: { data: [{ id: 'p', status: 'paid' }] },
      tasks: { data: [{ id: 't1' }] },
    })
    const res = await refreshMonthStoredEarnings(admin, '2026-01-01', '2026-02-01')
    expect(res).toEqual({ refreshed: 0, skipped: 'finalized' })
    expect(recalcCalls).toHaveLength(0)
  })
})
