/**
 * What the Payroll screen's Advances and Credits tabs are allowed to save, and
 * what "close without payment" answers when it closed nothing.
 *
 * Found by driving the screen in a browser with made-up people:
 *   - a ₹0 salary advance and a ₹0 credit line were both saved;
 *   - "Credit Returned" took ₹30,000 from somebody who owed ₹15,000, which
 *     dropped them off the list and took ₹15,000 off what everybody else owed;
 *   - a read that failed was answered as if nobody owed anything.
 *
 * The actions run against the REAL database client, with only the network
 * replaced by a small fake PostgREST that keeps rows in memory, so what is
 * checked is the rows a save leaves behind.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    /** Calls that fail, as "table.METHOD". */
    fail: new Set<string>(),
    seen: new Map<string, number>(),
    /** Every write, in order: "credit_ledger.POST" … */
    writes: [] as string[],
    /** Runs once, straight after the next read of that table: another screen getting in between. */
    afterRead: new Map<string, () => void>(),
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
    state.seen.set(key, (state.seen.get(key) ?? 0) + 1)
    if (method !== 'GET') state.writes.push(key)
    if (state.fail.has(key)) return json({ code: 'XX000', message: `${table} timed out` }, 500)
    const rows = (state.tables[table] ??= [])

    const tests: ((r: Row) => boolean)[] = []
    for (const [col, raw] of url.searchParams) {
      if (['select', 'order', 'limit', 'offset', 'columns'].includes(col)) continue
      const op = raw.slice(0, raw.indexOf('.'))
      const value = raw.slice(raw.indexOf('.') + 1)
      if (op === 'eq') tests.push(r => r[col] != null && (typeof r[col] === 'number' ? r[col] === Number(value) : String(r[col]) === value))
      else throw new Error(`fake PostgREST: filter not supported: ${col}=${raw}`)
    }
    const hit = () => rows.filter(r => tests.every(t => t(r)))
    const oneObject = (headers.get('Accept') || '').includes('vnd.pgrst.object+json')
    // credit_ledger points at its employee through entity_id, the others through employee_id.
    const withEmployee = (r: Row) => (url.searchParams.get('select') || '').includes('employee:employees')
      ? { ...r, employee: (state.tables.employees || []).find(e => e.id === (table === 'credit_ledger' ? r.entity_id : r.employee_id)) ?? null }
      : r
    const answer = (out: Row[], status = 200) => {
      const shaped = out.map(withEmployee)
      if (!oneObject) return json(shaped, status)
      return shaped.length === 1 ? json(shaped[0], status) : json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, 406)
    }
    const wantsRows = (headers.get('Prefer') || '').includes('return=representation')

    if (method === 'POST') {
      const body = JSON.parse(String(init.body))
      const list = (Array.isArray(body) ? body : [body]) as Row[]
      const made = list.map((b, i) => ({ id: `${table}-new-${rows.length + i + 1}`, created_at: '2026-12-26T10:00:00.000Z', ...b }))
      rows.push(...made)
      return wantsRows ? answer(made, 201) : new Response(null, { status: 201 })
    }
    if (method === 'PATCH') {
      const changed = hit()
      for (const r of changed) Object.assign(r, JSON.parse(String(init.body)))
      return wantsRows ? answer(changed) : new Response(null, { status: 204 })
    }
    const offset = Number(url.searchParams.get('offset') ?? 0)
    const limit = Number(url.searchParams.get('limit') ?? rows.length)
    const out = answer(hit().slice(offset, offset + limit))
    const then = state.afterRead.get(table)
    if (then) { state.afterRead.delete(table); then() }
    return out
  }) as typeof fetch

  return state
})

const activity = vi.hoisted(() => ({ log: [] as Row[] }))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/lib/permissions/check', () => {
  const ok = async () => ({ ok: true, employeeId: 'boss', isAdmin: true })
  return {
    requirePermission: ok, requireAnyPermission: ok, requireReadPermission: ok, requireAnyReadPermission: ok,
    requireAdmin: ok, loadCurrentUser: async () => null, hasPermission: () => true,
  }
})
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn(async (entry: Row) => { activity.log.push(entry) }) }))
vi.mock('@/lib/payroll/compute', () => ({
  computeMonthlyCommissions: vi.fn(async () => ({ ok: true, commissionByEmployee: {} })),
}))
vi.mock('@/lib/ownership/engine', () => ({ computeMonthlyOwnership: vi.fn(async () => ({})) }))
vi.mock('@/lib/payroll/adjustments', () => ({
  settleAdjustments: vi.fn(async () => ({ settled: 0 })), unsettleAdjustments: vi.fn(), pickAdjustmentTarget: vi.fn(),
  carryForwardShortfall: vi.fn(), dropCarryForward: vi.fn(),
  loadAdjustmentPlacement: vi.fn(async () => ({ adjustmentFor: () => 0 })),
}))
vi.mock('@/lib/supabase/admin', async () => {
  const { createClient } = await vi.importActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js')
  const client = createClient('https://example.supabase.co', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: (...args: Parameters<typeof fetch>) => db.fetch(...args) },
  })
  return { createAdminClient: () => client }
})

import {
  closePayrollWithoutPayment, convertCredit, createCreditEntry, createSalaryAdvance,
} from '@/app/(dashboard)/dashboard/payroll/actions'

const credit = (id: string, entity_id: string | null, credit_type: string, amount: number): Row =>
  ({ id, entity_type: 'employee', entity_id, credit_type, amount, credit_date: '2026-12-01', notes: null })
const ledger = () => db.tables.credit_ledger
const line = (over: Partial<Parameters<typeof createCreditEntry>[0]> = {}) => ({
  entity_type: 'employee', entity_id: 'emp-2', credit_type: 'returned', amount: 5000,
  credit_date: '2026-12-26', notes: '', ...over,
})

/**
 * CQID901 was given ₹50,000 and returned ₹10,000 (owes ₹40,000).
 * CQID902 was given ₹20,000 and returned ₹5,000 (owes ₹15,000).
 * CQID903 has no credit. ₹50,000 went out with nobody recorded against it.
 */
function seed() {
  db.fail.clear(); db.seen.clear(); db.writes.length = 0; db.afterRead.clear(); activity.log.length = 0
  db.tables = {
    employees: [
      { id: 'emp-1', cqid: 'CQID901' }, { id: 'emp-2', cqid: 'CQID902' }, { id: 'emp-3', cqid: 'CQID903' },
    ],
    credit_ledger: [
      credit('c1', 'emp-1', 'given', 50000), credit('c2', 'emp-1', 'returned', 10000),
      credit('c3', 'emp-2', 'given', 20000), credit('c4', 'emp-2', 'returned', 5000),
      credit('c5', null, 'given', 50000),
    ],
    salary_advances: [],
    payroll: [{
      id: 'p-nov', employee_id: 'emp-3', month: 11, year: 2026, status: 'pending',
      net_salary: 8000, adjustment_earned: 0, paid_date: null,
    }],
  }
}

beforeEach(() => { seed(); vi.clearAllMocks() })

describe('Add Advance', () => {
  const advance = (over: Partial<Parameters<typeof createSalaryAdvance>[0]> = {}) => ({
    employee_id: 'emp-1', amount: 5000, advance_date: '2026-12-26', reason: 'Medical', repayment_type: 'deduct_from_salary', ...over,
  })

  it('saves an advance as pending', async () => {
    const res = await createSalaryAdvance(advance())
    expect(res.ok).toBe(true)
    expect(db.tables.salary_advances).toEqual([expect.objectContaining({ employee_id: 'emp-1', amount: 5000, status: 'pending' })])
  })

  it.each([0, -500, NaN, Infinity])('refuses an amount of %s and saves nothing', async amount => {
    const res = await createSalaryAdvance(advance({ amount }))
    expect(res).toEqual({ ok: false, error: 'Enter an advance amount above zero.' })
    expect(db.tables.salary_advances).toEqual([])
    expect(db.writes).toEqual([])
  })

  it('refuses an advance for nobody', async () => {
    const res = await createSalaryAdvance(advance({ employee_id: '' }))
    expect(res).toEqual({ ok: false, error: 'Choose who the advance is for.' })
    expect(db.writes).toEqual([])
  })
})

describe('Add Credit', () => {
  it('saves a Credit Given without reading what is owed', async () => {
    const res = await createCreditEntry(line({ credit_type: 'given', amount: 1000 }))
    expect(res.ok).toBe(true)
    expect(ledger().at(-1)).toMatchObject({ entity_id: 'emp-2', credit_type: 'given', amount: 1000 })
    expect(db.seen.get('credit_ledger.GET')).toBeUndefined()
  })

  it('saves a return of part of what is owed, and of all of it', async () => {
    expect((await createCreditEntry(line({ amount: 5000 }))).ok).toBe(true)
    // ₹15,000 owed, ₹5,000 just returned: ₹10,000 is exactly the rest.
    const rest = await createCreditEntry(line({ amount: 10000 }))
    expect(rest.ok).toBe(true)
    expect(ledger().filter(r => r.entity_id === 'emp-2').map(r => `${r.credit_type} ${r.amount}`))
      .toEqual(['given 20000', 'returned 5000', 'returned 5000', 'returned 10000'])
  })

  it('refuses a return of more than the person owes, and saves nothing', async () => {
    const res = await createCreditEntry(line({ amount: 30000 }))
    expect(res).toEqual({
      ok: false,
      error: 'CQID902 owes ₹15,000. A return of ₹30,000 is more than that. If more was given, add the Credit Given first.',
    })
    expect(ledger()).toHaveLength(5)
    expect(db.writes).toEqual([])
  })

  it('checks the person named, not the money with nobody recorded against it', async () => {
    // ₹50,000 is outstanding with no one against it. CQID903 owes nothing.
    const res = await createCreditEntry(line({ entity_id: 'emp-3', amount: 1000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/^CQID903 has no credit outstanding/)
    expect(db.writes).toEqual([])
  })

  it.each([0, -100, NaN])('refuses an amount of %s for either kind', async amount => {
    for (const credit_type of ['given', 'returned']) {
      expect(await createCreditEntry(line({ credit_type, amount }))).toEqual({ ok: false, error: 'Enter an amount above zero.' })
    }
    expect(ledger()).toHaveLength(5)
    expect(db.writes).toEqual([])
  })

  it('refuses a conversion sent to this door: Settle is the one that checks the balance', async () => {
    const res = await createCreditEntry(line({ credit_type: 'converted_salary', amount: 90000 }))
    expect(res).toEqual({ ok: false, error: 'Choose Credit Given or Credit Returned.' })
    expect(db.writes).toEqual([])
  })

  it('refuses a line for nobody', async () => {
    expect(await createCreditEntry(line({ entity_id: '' }))).toEqual({ ok: false, error: 'Choose who the credit is for.' })
    expect(db.writes).toEqual([])
  })

  it('a ledger that cannot be read stops the return: it is not "nobody owes anything"', async () => {
    db.fail.add('credit_ledger.GET')
    const res = await createCreditEntry(line({ amount: 5000 }))
    expect(res).toEqual({ ok: false, error: 'What is owed could not be read, so the return was not saved. Try again.' })
    expect(db.writes).toEqual([])
  })

  it('a person who cannot be read stops the return too', async () => {
    db.fail.add('employees.GET')
    const res = await createCreditEntry(line({ amount: 5000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/could not be read/)
    expect(db.writes).toEqual([])
  })
})

describe('Settle', () => {
  const settle = (over: Partial<Parameters<typeof convertCredit>[0]> = {}) =>
    ({ entityId: 'emp-2', kind: 'returned' as const, amount: 5000, date: '2026-12-26', note: null, ...over })

  it('still settles part of a balance and says what is left', async () => {
    const res = await convertCredit(settle())
    expect(res.ok).toBe(true)
    expect(res.data!.outstandingAfter).toBe(10000)
    expect(ledger().at(-1)).toMatchObject({ entity_id: 'emp-2', credit_type: 'returned', amount: 5000 })
  })

  it('still refuses more than is outstanding', async () => {
    const res = await convertCredit(settle({ amount: 15000.01 }))
    expect(res).toEqual({ ok: false, error: 'That is more than the ₹15,000 outstanding.' })
    expect(db.writes).toEqual([])
  })

  it('a ledger that cannot be read is said to be unread, not empty', async () => {
    db.fail.add('credit_ledger.GET')
    const res = await convertCredit(settle())
    // It used to answer "Nothing is outstanding to settle."
    expect(res).toEqual({ ok: false, error: 'What is owed could not be read, so nothing was settled. Try again.' })
    expect(db.writes).toEqual([])
  })

  it('a person who cannot be read is not checked against the nobody-recorded balance', async () => {
    // ₹40,000 is more than CQID902 owes (₹15,000) and less than the ₹50,000
    // with no one against it. With the person unread, the check used to run on
    // the ₹50,000 and save a ₹40,000 settlement on CQID902.
    db.fail.add('employees.GET')
    const res = await convertCredit(settle({ amount: 40000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/could not be read/)
    expect(ledger()).toHaveLength(5)
    expect(db.writes).toEqual([])
  })
})

describe('Already paid outside the app — close it', () => {
  it('closes a pending payslip with the last day of its month and no Cash Book entry', async () => {
    const res = await closePayrollWithoutPayment('p-nov')
    expect(res.ok).toBe(true)
    expect(db.tables.payroll[0]).toMatchObject({ status: 'paid', paid_date: '2026-11-30' })
    expect(db.writes).toEqual(['payroll.PATCH'])
    expect(activity.log).toEqual([expect.objectContaining({ action: 'marked_paid', detail: expect.objectContaining({ outside_app: true, cashbook: false }) })])
  })

  it('says so when a payment from another screen got there first, and records nothing as its own', async () => {
    // Between this action reading the payslip and writing it, Mark Paid on
    // another screen pays it today, with a Cash Book entry.
    db.afterRead.set('payroll', () => {
      Object.assign(db.tables.payroll[0], { status: 'paid', paid_date: '2026-12-26' })
    })
    const res = await closePayrollWithoutPayment('p-nov')
    // It used to answer ok with paid_date 2026-11-30: the screen then showed
    // "Payslip closed", no Cash Book entry, for a payslip that had one.
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/paid or closed from another screen/)
    expect(db.tables.payroll[0]).toMatchObject({ status: 'paid', paid_date: '2026-12-26' })
    expect(activity.log).toEqual([])
  })

  it('a payslip already paid is still refused before anything is written', async () => {
    db.tables.payroll[0].status = 'paid'
    expect(await closePayrollWithoutPayment('p-nov')).toEqual({ ok: false, error: 'Already paid' })
    expect(db.writes).toEqual([])
  })
})
