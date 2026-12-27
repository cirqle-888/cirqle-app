/**
 * The monthly payroll draft takes pending salary advances off the payslips it
 * drafts, the way Generate on the Payroll screen does.
 *
 * It used to draft every payslip with an advance deduction of 0. Nothing can
 * add the deduction to a payslip that already exists, and Generate only makes
 * payslips for people who do not have one yet, so an advance was never
 * recovered from a drafted payslip.
 *
 * The route runs here against the REAL database client, with only the network
 * replaced by a small fake PostgREST that keeps rows in memory. What is
 * checked is what a run leaves behind: the payslips, and each advance.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    /** Calls that fail, as "table.METHOD"; a number fails only that call of its kind (1 = the first). */
    fail: new Map<string, number | true>(),
    seen: new Map<string, number>(),
    /** Every write, in order: "salary_advances.PATCH", "payroll.POST" … */
    writes: [] as string[],
    commission: {} as Record<string, number>,
    ownership: {} as Record<string, number>,
    adjustment: {} as Record<string, number>,
    fetch: null as unknown as typeof fetch,
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  state.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const table = url.pathname.split('/').pop() as string
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    const key = `${table}.${method}`
    const nth = (state.seen.get(key) ?? 0) + 1
    state.seen.set(key, nth)
    if (method !== 'GET') state.writes.push(key)
    const failing = state.fail.get(key)
    if (failing === true || failing === nth) return json({ code: 'XX000', message: `${table} timed out` }, 500)
    const rows = (state.tables[table] ??= [])

    const tests: ((r: Row) => boolean)[] = []
    for (const [col, raw] of url.searchParams) {
      if (['select', 'order', 'limit', 'columns'].includes(col)) continue
      const op = raw.slice(0, raw.indexOf('.'))
      const value = raw.slice(raw.indexOf('.') + 1)
      if (op === 'eq') tests.push(r => r[col] != null && (typeof r[col] === 'number' ? r[col] === Number(value) : String(r[col]) === value))
      else if (op === 'in') {
        const set = value.slice(1, -1).split(',').map(v => v.replace(/^"|"$/g, ''))
        tests.push(r => set.includes(String(r[col])))
      } else throw new Error(`fake PostgREST: filter not supported: ${col}=${raw}`)
    }
    const hit = () => rows.filter(r => tests.every(t => t(r)))
    const wantsRows = (headers.get('Prefer') || '').includes('return=representation')

    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      const list = (Array.isArray(body) ? body : [body]) as Row[]
      // The table allows one payslip for an employee and month.
      if (table === 'payroll' && list.some(b => rows.some(r => r.employee_id === b.employee_id && r.month === b.month && r.year === b.year))) {
        return json({ code: '23505', message: 'duplicate key value violates unique constraint "payroll_employee_id_month_year_key"' }, 409)
      }
      const made = list.map((b, i) => ({ id: `${table}-new-${rows.length + i + 1}`, created_at: '2027-01-01T05:00:00.000Z', ...b }))
      rows.push(...made)
      return wantsRows ? json(made, 201) : new Response(null, { status: 201 })
    }
    if (method === 'PATCH') {
      const changed = hit()
      for (const r of changed) Object.assign(r, JSON.parse(String(init.body)))
      return wantsRows ? json(changed) : new Response(null, { status: 204 })
    }
    return json(hit())
  }) as typeof fetch

  return state
})

const notifyAdmins = vi.hoisted(() => vi.fn<(n: { message?: string }) => Promise<void>>(async () => undefined))
const logCronRun = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined))

vi.mock('@/lib/auth/cron', () => ({ isCronAuthorized: () => true }))
vi.mock('@/lib/notifications/create', () => ({ notifyAdmins }))
vi.mock('@/lib/cron/log', () => ({ logCronRun }))
vi.mock('@/lib/payroll/compute', () => ({
  computeMonthlyCommissions: vi.fn(async () => ({ ok: true, commissionByEmployee: db.commission })),
}))
vi.mock('@/lib/ownership/engine', () => ({ computeMonthlyOwnership: vi.fn(async () => db.ownership) }))
vi.mock('@/lib/payroll/adjustments', () => ({
  loadAdjustmentPlacement: vi.fn(async () => ({ adjustmentFor: (id: string) => db.adjustment[id] ?? 0 })),
}))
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
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const advances = () => db.tables.salary_advances
const advance = (id: string) => advances().find(a => a.id === id) as Row
const brief = () => advances().map(a => `${a.id}: ${a.amount} ${a.status}`)
const payslipOf = (employeeId: string) => db.tables.payroll.find(p => p.employee_id === employeeId && p.month === 12 && p.year === 2026) as Row
const pendingAdvance = (id: string, employee_id: string, amount: number, advance_date: string, extra: Row = {}): Row => ({
  id, employee_id, amount, advance_date, created_at: `${advance_date}T06:00:00.000Z`, reason: 'Medical', notes: null,
  repayment_type: 'deduct_from_salary', status: 'pending', ...extra,
})

/**
 * Run on 1 January 2027, so the month drafted is December 2026.
 * emp-1 earns ₹30,000 and took ₹10,000 and ₹4,000. emp-2 earns ₹4,000 and took ₹6,000.
 * emp-3 earns ₹20,000 and took nothing. emp-gone took ₹3,000 and has left.
 */
function seed() {
  db.fail.clear(); db.seen.clear(); db.writes.length = 0
  db.commission = {}; db.ownership = {}; db.adjustment = {}
  db.tables = {
    employees: [
      { id: 'emp-1', cqid: 'CQID900', base_salary: 30000, is_active: true },
      { id: 'emp-2', cqid: 'CQID901', base_salary: 4000, is_active: true },
      { id: 'emp-3', cqid: 'CQID902', base_salary: 20000, is_active: true },
      { id: 'emp-gone', cqid: 'CQID903', base_salary: 15000, is_active: false },
    ],
    payroll: [],
    salary_advances: [
      pendingAdvance('adv-nov', 'emp-1', 10000, '2026-11-05'),
      pendingAdvance('adv-dec', 'emp-1', 4000, '2026-12-02', { notes: 'Paid in cash' }),
      pendingAdvance('adv-small-pay', 'emp-2', 6000, '2026-12-03'),
      pendingAdvance('adv-gone', 'emp-gone', 3000, '2026-10-01'),
      pendingAdvance('adv-old', 'emp-3', 5000, '2026-06-01', { status: 'repaid' }),
    ],
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-01T05:00:00.000Z'))
  seed()
  vi.clearAllMocks()
})
afterEach(() => { vi.useRealTimers() })

describe('the monthly payroll draft and pending advances', () => {
  it('takes a pending advance off the payslip it drafts, and marks it recovered', async () => {
    const { status, body } = await run()
    expect(status).toBe(200)
    expect(body).toMatchObject({ ok: true, month: 12, year: 2026, drafted: 3, advancesDeducted: 2 })
    expect(payslipOf('emp-1')).toMatchObject({ base_salary: 30000, advances_deducted: 14000, net_salary: 16000, status: 'pending' })
    expect(advance('adv-nov').status).toBe('repaid')
    expect(advance('adv-dec').status).toBe('repaid')
    // Nobody else's payslip or advance moves.
    expect(payslipOf('emp-3')).toMatchObject({ advances_deducted: 0, net_salary: 20000 })
    expect(advance('adv-old')).toMatchObject({ amount: 5000, status: 'repaid' })
  })

  it('never takes more than the payslip pays: the rest of the advance stays pending', async () => {
    await run()
    // ₹4,000 of pay against a ₹6,000 advance.
    expect(payslipOf('emp-2')).toMatchObject({ advances_deducted: 4000, net_salary: 0 })
    const theirs = advances().filter(a => a.employee_id === 'emp-2')
    expect(theirs.map(a => `${a.amount} ${a.status}`)).toEqual(['2000 pending', '4000 repaid'])
    expect(theirs[0].notes).toBe('Part of this advance was recovered from the Dec 2026 payslip. The amount shown is what is still to recover.')
    expect(theirs[1]).toMatchObject({ advance_date: '2026-12-03', reason: 'Medical', notes: 'Part of the advance of 2026-12-03, recovered from the Dec 2026 payslip.' })
  })

  it('the next month carries on from the balance', async () => {
    await run()
    vi.setSystemTime(new Date('2027-02-01T05:00:00.000Z'))
    await run()
    const january = db.tables.payroll.find(p => p.employee_id === 'emp-2' && p.month === 1 && p.year === 2027) as Row
    expect(january).toMatchObject({ advances_deducted: 2000, net_salary: 2000 })
    const theirs = advances().filter(a => a.employee_id === 'emp-2')
    expect(theirs.every(a => a.status === 'repaid')).toBe(true)
    // ₹6,000 was given: ₹4,000 + ₹2,000 came back.
    expect(theirs.reduce((sum, a) => sum + Number(a.amount), 0)).toBe(6000)
  })

  it('counts the month\'s commission in what the payslip pays', async () => {
    db.commission = { 'emp-2': 1500.4 }
    await run()
    // 4,000 + 1,500 (commission is drafted in whole rupees)
    expect(payslipOf('emp-2')).toMatchObject({ commission_earned: 1500, advances_deducted: 5500, net_salary: 0 })
    expect(advance('adv-small-pay')).toMatchObject({ amount: 500, status: 'pending' })
  })

  it('leaves ownership rewards and corrections out of what an advance may take', async () => {
    db.tables.employees[1].base_salary = 0
    db.ownership = { 'emp-2': 800 }
    db.adjustment = { 'emp-1': -5000 }
    await run()
    // Paid only an ownership reward: drafted, with nothing taken for the advance.
    expect(payslipOf('emp-2')).toMatchObject({ ownership_earned: 800, advances_deducted: 0, net_salary: 800 })
    expect(advance('adv-small-pay')).toMatchObject({ amount: 6000, status: 'pending' })
    // A correction owed by the employee does not shrink what the advance takes.
    expect(payslipOf('emp-1')).toMatchObject({ adjustment_earned: -5000, advances_deducted: 14000, net_salary: 11000 })
  })

  it('does not touch the advances of someone who is not drafted', async () => {
    // emp-1 already has a December payslip; emp-gone is no longer active.
    db.tables.payroll.push({ id: 'made-by-hand', employee_id: 'emp-1', month: 12, year: 2026, advances_deducted: 0, net_salary: 30000, status: 'pending' })
    const { body } = await run()
    expect(body).toMatchObject({ drafted: 2, advancesDeducted: 1 })
    expect(payslipOf('emp-1')).toMatchObject({ id: 'made-by-hand', advances_deducted: 0 })
    expect(brief().slice(0, 2)).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending'])
    expect(advance('adv-gone')).toMatchObject({ amount: 3000, status: 'pending' })
  })

  it('with no advance pending, drafts exactly as before and writes nothing to the advances', async () => {
    for (const a of advances()) a.status = 'repaid'
    const { body } = await run()
    expect(body).toMatchObject({ ok: true, month: 12, year: 2026, drafted: 3 })
    expect(db.tables.payroll.map(p => `${p.employee_id}: ${p.advances_deducted} ${p.net_salary}`))
      .toEqual(['emp-1: 0 30000', 'emp-2: 0 4000', 'emp-3: 0 20000'])
    expect(db.writes).toEqual(['payroll.POST'])
  })

  it('tells the admins how many payslips carry an advance deduction, without amounts', async () => {
    await run()
    expect(notifyAdmins).toHaveBeenCalledTimes(1)
    expect(notifyAdmins.mock.calls[0][0].message).toBe('Review and mark paid in HR & Payroll. Pending advances were deducted on 2 payslips.')

    seed(); vi.clearAllMocks()
    for (const a of advances()) a.status = 'repaid'
    await run()
    expect(notifyAdmins.mock.calls[0][0].message).toBe('Review and mark paid in HR & Payroll.')
  })

  it('drafts nothing when the advances cannot be read: a failed read is not "no advances"', async () => {
    db.fail.set('salary_advances.GET', true)
    const { status, body } = await run()
    expect(status).toBe(500)
    expect(body).toEqual({ ok: false, error: 'Nothing was drafted: the pending advances could not be read (salary_advances timed out).' })
    expect(db.writes).toEqual([])
    expect(logCronRun).toHaveBeenCalledWith(expect.anything(), 'payroll-draft', false, { month: 12, year: 2026 }, body.error)
    expect(notifyAdmins).not.toHaveBeenCalled()
  })

  it('drafts nothing when an advance cannot be updated, and puts back the ones it had updated', async () => {
    // emp-1's two advances are the first update; emp-2's part recovery is the second.
    db.fail.set('salary_advances.PATCH', 2)
    const { status, body } = await run()
    expect(status).toBe(500)
    expect(body.error).toBe('Nothing was drafted. The advance could not be updated (salary_advances timed out).')
    expect(db.tables.payroll).toEqual([])
    expect(brief()).toEqual([
      'adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-small-pay: 6000 pending', 'adv-gone: 3000 pending', 'adv-old: 5000 repaid',
    ])
    expect(notifyAdmins).not.toHaveBeenCalled()
  })

  it('puts the advances back when the payslips do not save', async () => {
    db.fail.set('payroll.POST', true)
    const { status, body } = await run()
    expect(status).toBe(500)
    expect(body.error).toBe('payroll timed out')
    expect(brief()).toEqual([
      'adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-small-pay: 6000 pending', 'adv-gone: 3000 pending', 'adv-old: 5000 repaid',
    ])
    expect(advance('adv-small-pay').notes).toBeNull()
    expect(advance('adv-dec').notes).toBe('Paid in cash')
  })

  it('still drafts when only the record of a part recovered cannot be written, and says so in the run log', async () => {
    db.fail.set('salary_advances.POST', true)
    const { status, body } = await run()
    expect(status).toBe(200)
    expect(body).toMatchObject({ ok: true, drafted: 3, advanceNote: expect.stringContaining('could not be written (salary_advances timed out)') })
    // What is still to recover is right.
    expect(advance('adv-small-pay')).toMatchObject({ amount: 2000, status: 'pending' })
    expect(payslipOf('emp-2')).toMatchObject({ advances_deducted: 4000 })
  })

  it('a second run in the same month drafts nothing and takes nothing more', async () => {
    await run()
    const after = JSON.stringify(db.tables)
    db.writes.length = 0
    const { body } = await run()
    expect(body).toMatchObject({ ok: true, drafted: 0 })
    expect(db.writes).toEqual([])
    expect(JSON.stringify(db.tables)).toBe(after)
  })
})
