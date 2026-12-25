import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

vi.mock('next/headers', () => ({ cookies: () => ({}) }))
vi.mock('@/lib/sync/integrity', () => ({ syncDraftInvoices: vi.fn() }))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({ resyncDerivedForSource: vi.fn() }))
vi.mock('@/lib/analytics/invalidate', () => ({ invalidateAnalyticsForDates: vi.fn() }))
vi.mock('@/lib/requests/task-sync', () => ({ syncRequestStatusFromTask: vi.fn() }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))

import { unbilledTasks } from './ops-actions'

/**
 * The unbilled list read `.order('task_date').limit(500)`: the OLDEST 500
 * finished tasks. Past that many, the newest work fell off the list and out of
 * the total. This runs the real Supabase client against a fake database API
 * that serves `count` finished tasks, oldest first, and honours offset/limit.
 */
function fakeDb(count: number) {
  const taskCalls: { limit: string | null; offset: string | null; order: string | null }[] = []
  const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (!url.pathname.endsWith('/tasks')) return json([])   // invoice lines: nothing is billed
    taskCalls.push({ limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'), order: url.searchParams.get('order') })
    const offset = Number(url.searchParams.get('offset') ?? 0)
    const limit = Number(url.searchParams.get('limit') ?? 1000)
    const rows = []
    for (let i = offset; i < Math.min(offset + limit, count); i++) {
      rows.push({
        id: `t${i}`, task_number: i + 1, title: `Job ${i + 1}`, status: 'done', task_date: '2026-12-01',
        billing_amount_inr: 100, is_billable: true, package_id: null, client: { name: 'Corner Shop' }, service: { name: 'Poster' },
      })
    }
    return json(rows)
  }
  const db = createClient('https://example.supabase.co', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: fetchImpl as typeof fetch },
  })
  return { db, taskCalls }
}

describe('unbilledTasks reads every finished task', () => {
  it('lists the newest work when more than 500 tasks are finished', async () => {
    const { db, taskCalls } = fakeDb(620)
    const res = await unbilledTasks(db, {})
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // The old read stopped at 500: Job 501 to Job 620 were missing, ₹12,000 short.
    expect(res.unbilled).toHaveLength(620)
    expect(res.unbilled.at(-1)?.task_number).toBe(620)
    expect(res.total_inr).toBe(62000)
    expect(taskCalls.every(c => c.limit !== '500')).toBe(true)
  })

  it('goes past the 1,000-row page of the database API, in a stable order', async () => {
    const { db, taskCalls } = fakeDb(2300)
    const res = await unbilledTasks(db, {})
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.unbilled.map(r => r.task_number)).toEqual(Array.from({ length: 2300 }, (_, i) => i + 1))
    // Pages are only stable when the order ends on a unique column.
    expect(taskCalls.every(c => c.order === 'task_date.asc,id.asc')).toBe(true)
    expect(taskCalls.length).toBeGreaterThan(1)
  })
})
