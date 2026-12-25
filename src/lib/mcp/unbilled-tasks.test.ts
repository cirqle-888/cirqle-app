/* eslint-disable @typescript-eslint/no-explicit-any -- a hand-made stand-in for the Supabase query builder. */
import { describe, expect, it, vi } from 'vitest'

// The paging itself is tested against the real client in unbilled-tasks-paging.test.ts.
vi.mock('@/lib/supabase/server', () => ({
  fetchAll: vi.fn(async (q: any) => { const { data, error } = await q; return error ? { data: [], error } : { data: data ?? [] } }),
}))
vi.mock('@/lib/sync/integrity', () => ({ syncDraftInvoices: vi.fn() }))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({ resyncDerivedForSource: vi.fn() }))
vi.mock('@/lib/analytics/invalidate', () => ({ invalidateAnalyticsForDates: vi.fn() }))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn() }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))

import { unbilledTasks } from './ops-actions'

/** Every filter returns the same builder; awaiting it gives the table's canned result. */
function stubAdmin(results: Record<string, { data: any; error: any }>) {
  return {
    from(table: string) {
      const b: any = { then: (ok: any, fail: any) => Promise.resolve(results[table]).then(ok, fail) }
      for (const m of ['select', 'is', 'in', 'not', 'order', 'limit', 'eq', 'gte', 'lte']) b[m] = () => b
      return b
    },
  } as any
}

const task = (id: string, n: number) => ({
  id, task_number: n, title: `Job ${n}`, status: 'done', task_date: '2026-12-01',
  billing_amount_inr: 1000, is_billable: true, package_id: null, client: { name: 'Client' }, service: { name: 'Poster' },
})

describe('unbilledTasks', () => {
  it('lists work again when its only invoice line is on a cancelled invoice', async () => {
    const res = await unbilledTasks(stubAdmin({
      tasks: { data: [task('t1', 1), task('t2', 2), task('t3', 3)], error: null },
      invoice_items: { data: [
        { task_id: 't1', invoice: { status: 'cancelled' } },
        { task_id: 't2', invoice: { status: 'sent' } },
      ], error: null },
    }), {})
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // t1: cancelled invoice, so unbilled again. t2: billed. t3: never billed.
    expect(res.unbilled.map(r => r.task_number)).toEqual([1, 3])
    expect(res.total_inr).toBe(2000)
  })

  it('reports a failed lookup instead of calling every task unbilled', async () => {
    const res = await unbilledTasks(stubAdmin({
      tasks: { data: [task('t1', 1)], error: null },
      invoice_items: { data: null, error: { message: 'timeout' } },
    }), {})
    expect(res).toEqual({ ok: false, error: 'timeout' })
  })
})
