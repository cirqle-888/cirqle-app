/**
 * The daily job that creates the next occurrence of a recurring task.
 *
 * A repeat interval the job does not know used to make it create the same
 * day's task again and again: the "next date" came back unchanged, the walk
 * forward never moved, and each run added 31 copies for that series. Done
 * tasks are billed, so that is 31 invoice lines a day.
 *
 * The route runs here against the REAL database client, with only the network
 * replaced by a small fake PostgREST that keeps rows in memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    writes: [] as string[],
    fetch: null as unknown as typeof fetch,
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  /** "col.op.value" → a test on one row. */
  const test = (col: string, op: string, value: string) => (r: Row) => {
    if (op === 'eq') return r[col] != null && String(r[col]) === value
    if (op === 'neq') return r[col] == null || String(r[col]) !== value
    if (op === 'is') return value === 'null' ? r[col] == null : String(r[col]) === value
    throw new Error(`fake PostgREST: filter not supported: ${col}=${op}.${value}`)
  }

  state.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const table = url.pathname.split('/').pop() as string
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    if (method !== 'GET') state.writes.push(`${table}.${method}`)
    const rows = (state.tables[table] ??= [])

    const tests: ((r: Row) => boolean)[] = []
    for (const [col, raw] of url.searchParams) {
      if (['select', 'order', 'limit', 'columns'].includes(col)) continue
      if (col === 'or') {
        const any = raw.slice(1, -1).split(',').map(part => {
          const [c, op, ...rest] = part.split('.')
          return test(c, op, rest.join('.'))
        })
        tests.push(r => any.some(t => t(r)))
        continue
      }
      tests.push(test(col, raw.slice(0, raw.indexOf('.')), raw.slice(raw.indexOf('.') + 1)))
    }
    let out = rows.filter(r => tests.every(t => t(r)))
    const order = url.searchParams.get('order')
    if (order) {
      const [col, dir] = order.split('.')
      const cmp = (a: unknown, b: unknown) => typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))
      out = [...out].sort((a, b) => cmp(a[col], b[col]) * (dir === 'desc' ? -1 : 1))
    }
    const limit = url.searchParams.get('limit')
    if (limit) out = out.slice(0, Number(limit))

    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      const list = (Array.isArray(body) ? body : [body]) as Row[]
      const made = list.map((b, i) => ({ id: `${table}-new-${rows.length + i + 1}`, ...b }))
      rows.push(...made)
      return (headers.get('Prefer') || '').includes('return=representation') ? json(made, 201) : new Response(null, { status: 201 })
    }
    return json(out)
  }) as typeof fetch

  return state
})

const logCronRun = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined))
const notifyAdmins = vi.hoisted(() => vi.fn<(n: { title?: string; message?: string }) => Promise<void>>(async () => undefined))

vi.mock('@/lib/auth/cron', () => ({ isCronAuthorized: () => true }))
vi.mock('@/lib/cron/log', () => ({ logCronRun }))
vi.mock('@/lib/notifications/create', () => ({ notifyAdmins }))
vi.mock('@/lib/packages/auto-link', () => ({ autoLinkTaskPackage: vi.fn(async () => undefined) }))
vi.mock('@/lib/tasks/derived-billing-sync', () => ({ recomputeDerivedTask: vi.fn(async () => undefined) }))
vi.mock('@/lib/supabase/server', async () => {
  const { createClient } = await vi.importActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js')
  const client = createClient('https://example.supabase.co', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (...args: Parameters<typeof fetch>) => db.fetch(...args) },
  })
  return { createAdminClient: () => client }
})

import { GET } from './route'

const run = async () => {
  const res = await GET({} as NextRequest)
  return { status: res.status, body: await res.json() as { ok: boolean; instancesGenerated: number; errors?: string[] } }
}
const series = (id: string, over: Row = {}): Row => ({
  id, task_number: 1, title: `Series ${id}`, description: null, client_id: 'c1', service_id: 's1', status: 'done',
  billing_amount: 5000, billing_amount_inr: 5000, quantity: 1, currency: 'INR', task_date: '2026-11-20',
  is_recurring: true, recurring_interval: 'monthly', recurring_end_date: null, recurring_parent_id: null, deleted_at: null,
  ...over,
})
const made = () => db.tables.tasks.filter(t => t.recurring_parent_id)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // 20 December 2026, late morning in India.
  vi.setSystemTime(new Date('2026-12-20T06:00:00.000Z'))
  db.writes.length = 0
  db.tables = { tasks: [] }
  vi.clearAllMocks()
})
afterEach(() => { vi.useRealTimers() })

describe('the recurring task job', () => {
  it('creates the occurrence whose day has come, once', async () => {
    db.tables.tasks = [series('monthly-1', { task_number: 7 })]
    const { body } = await run()
    expect(body).toMatchObject({ ok: true, instancesGenerated: 1 })
    expect(made()).toEqual([expect.objectContaining({
      task_date: '2026-12-20', recurring_parent_id: 'monthly-1', is_recurring: false, status: 'pending',
      task_number: 8, billing_amount_inr: 5000,
    })])

    // The same day again: the series has moved on, nothing more is created.
    db.writes.length = 0
    expect((await run()).body).toMatchObject({ ok: true, instancesGenerated: 0 })
    expect(db.writes).toEqual([])
  })

  it('leaves a date that has not come yet alone', async () => {
    db.tables.tasks = [series('monthly-2', { task_date: '2026-11-25' })]
    expect((await run()).body).toMatchObject({ ok: true, instancesGenerated: 0 })
    expect(made()).toEqual([])
  })

  it('an interval it does not know creates nothing, and the run says which series', async () => {
    db.tables.tasks = [series('odd-1', { recurring_interval: 'quarterly' })]
    const { status, body } = await run()
    expect(status).toBe(200)
    expect(body.ok).toBe(false)
    expect(body.instancesGenerated).toBe(0)
    expect(body.errors).toEqual(['odd-1: unknown repeat interval "quarterly", nothing was generated for this series'])
    expect(made()).toEqual([])
    expect(db.writes).toEqual([])
    expect(logCronRun).toHaveBeenCalledWith(expect.anything(), 'recurring-tasks', false,
      { seriesChecked: 1, instancesGenerated: 0 }, body.errors![0])
    expect(notifyAdmins).not.toHaveBeenCalled()
  })

  it('one odd series does not hold up the others', async () => {
    db.tables.tasks = [
      series('odd-2', { recurring_interval: 'Monthly', task_number: 3 }),
      series('weekly-1', { recurring_interval: 'weekly', task_date: '2026-12-13', task_number: 4 }),
    ]
    const { body } = await run()
    expect(body.instancesGenerated).toBe(1)
    expect(body.errors).toHaveLength(1)
    expect(made().map(t => `${t.recurring_parent_id} ${t.task_date}`)).toEqual(['weekly-1 2026-12-20'])
  })

  it('catches up on the days it missed, each on its own date, and never the same date twice', async () => {
    db.tables.tasks = [series('daily-1', { recurring_interval: 'daily', task_date: '2026-12-16' })]
    await run()
    const dates = made().map(t => t.task_date)
    expect(dates).toEqual(['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'])
    expect(new Set(dates).size).toBe(dates.length)
  })

  it('stops at the end date of the series', async () => {
    db.tables.tasks = [series('daily-2', { recurring_interval: 'daily', task_date: '2026-12-16', recurring_end_date: '2026-12-18' })]
    await run()
    expect(made().map(t => t.task_date)).toEqual(['2026-12-17', '2026-12-18'])
  })
})
