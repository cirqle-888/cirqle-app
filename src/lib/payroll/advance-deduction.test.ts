/**
 * A payslip's advance deduction recovers the advances it covers, and no more.
 *
 * Saving a payslip with ANY advance deduction used to mark every pending
 * advance of that employee repaid: ₹2,000 taken off against a ₹10,000 advance
 * closed the whole ₹10,000. And the write was never checked, so when it failed
 * the advance stayed pending and came off the next payslip again.
 *
 * The plan is tested on its own. The two actions that save a payslip run
 * against the REAL database client, with only the network replaced by a small
 * fake PostgREST that keeps rows in memory, so what is checked is the rows a
 * save leaves behind: the payslip, and each advance.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Row[]>,
    /** Calls that fail, as "table.METHOD"; a number fails only that call of its kind (1 = the first). */
    fail: new Map<string, number | true>(),
    seen: new Map<string, number>(),
    /** Every write, in order: "salary_advances.PATCH", "payroll.POST" … */
    writes: [] as string[],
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
    const oneObject = (headers.get('Accept') || '').includes('vnd.pgrst.object+json')
    const withEmployee = (r: Row) => (url.searchParams.get('select') || '').includes('employee:employees')
      ? { ...r, employee: (state.tables.employees || []).find(e => e.id === r.employee_id) ?? null }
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
      // The table allows one payslip for an employee and month.
      if (table === 'payroll' && list.some(b => rows.some(r => r.employee_id === b.employee_id && r.month === b.month && r.year === b.year))) {
        return json({ code: '23505', message: 'duplicate key value violates unique constraint "payroll_employee_id_month_year_key"' }, 409)
      }
      const made = list.map((b, i) => ({ id: `${table}-new-${rows.length + i + 1}`, created_at: '2026-12-25T10:00:00.000Z', ...b }))
      rows.push(...made)
      return wantsRows ? answer(made, 201) : new Response(null, { status: 201 })
    }
    if (method === 'PATCH') {
      const changed = hit()
      for (const r of changed) Object.assign(r, JSON.parse(String(init.body)))
      return wantsRows ? answer(changed) : new Response(null, { status: 204 })
    }
    return answer(hit())
  }) as typeof fetch

  return state
})

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/server', () => ({ after: vi.fn() }))
vi.mock('@/lib/permissions/check', () => {
  const ok = async () => ({ ok: true, employeeId: 'boss', isAdmin: true })
  return {
    requirePermission: ok, requireAnyPermission: ok, requireReadPermission: ok, requireAnyReadPermission: ok,
    requireAdmin: ok, loadCurrentUser: async () => null, hasPermission: () => true,
  }
})
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn(async () => undefined) }))
vi.mock('@/lib/payroll/compute', () => ({
  computeMonthlyCommissions: vi.fn(async () => ({ ok: true, commissionByEmployee: {} })),
}))
vi.mock('@/lib/ownership/engine', () => ({ computeMonthlyOwnership: vi.fn(async () => ({})) }))
vi.mock('@/lib/payroll/adjustments', () => ({
  settleAdjustments: vi.fn(), unsettleAdjustments: vi.fn(), pickAdjustmentTarget: vi.fn(),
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

import { bulkGeneratePayroll, createPayrollRecord } from '@/app/(dashboard)/dashboard/payroll/actions'
import { planAdvanceRecovery, type PendingAdvance } from './advance-recovery'

const adv = (id: string, amount: number, advance_date: string, extra: Partial<PendingAdvance> = {}): PendingAdvance =>
  ({ id, employee_id: 'emp-1', amount, advance_date, ...extra })

describe('planAdvanceRecovery', () => {
  it('recovers nothing for no deduction', () => {
    expect(planAdvanceRecovery([adv('a', 10000, '2026-11-05')], 0)).toEqual({ repaid: [], part: null, unmatched: 0 })
  })

  it('a deduction that covers everything pending repays all of it', () => {
    const plan = planAdvanceRecovery([adv('a', 10000, '2026-11-05'), adv('b', 2500.5, '2026-12-01')], 12500.5)
    expect(plan.repaid.map(a => a.id)).toEqual(['a', 'b'])
    expect(plan.part).toBeNull()
    expect(plan.unmatched).toBe(0)
  })

  it('a smaller deduction recovers that much and leaves the balance', () => {
    const plan = planAdvanceRecovery([adv('a', 10000, '2026-11-05')], 2000)
    expect(plan.repaid).toEqual([])
    expect(plan.part).toMatchObject({ advance: { id: 'a' }, recovered: 2000, balance: 8000 })
  })

  it('goes oldest first, whatever order the rows come in', () => {
    const plan = planAdvanceRecovery([
      adv('newest', 4000, '2026-12-10'),
      adv('oldest', 3000, '2026-10-01'),
      adv('same-day-later', 1000, '2026-11-01', { created_at: '2026-11-01T12:00:00Z' }),
      adv('same-day-earlier', 1000, '2026-11-01', { created_at: '2026-11-01T09:00:00Z' }),
    ], 4500)
    expect(plan.repaid.map(a => a.id)).toEqual(['oldest', 'same-day-earlier'])
    expect(plan.part).toMatchObject({ advance: { id: 'same-day-later' }, recovered: 500, balance: 500 })
    expect(plan.unmatched).toBe(0)
  })

  it('says how much was deducted beyond every pending advance', () => {
    expect(planAdvanceRecovery([adv('a', 3000, '2026-11-05')], 5000)).toMatchObject({ unmatched: 2000, part: null })
    expect(planAdvanceRecovery([], 5000)).toEqual({ repaid: [], part: null, unmatched: 5000 })
  })

  it('works in paise, so cents that do not add up in floating point still do', () => {
    // 0.1 + 0.2 is not 0.3 in floating point
    const plan = planAdvanceRecovery([adv('a', 0.1, '2026-11-01'), adv('b', 0.2, '2026-11-02')], 0.3)
    expect(plan.repaid.map(a => a.id)).toEqual(['a', 'b'])
    expect(plan).toMatchObject({ part: null, unmatched: 0 })
    expect(planAdvanceRecovery([adv('a', 1000.1, '2026-11-01')], 333.33).part).toMatchObject({ recovered: 333.33, balance: 666.77 })
  })
})

const advances = () => db.tables.salary_advances
const advance = (id: string) => advances().find(a => a.id === id) as Row
const brief = () => advances().map(a => `${a.id}: ${a.amount} ${a.status}`)
const payslip = (over: Row = {}) => ({
  employee_id: 'emp-1', month: 12, year: 2026, base_salary: 30000, commission_earned: 0,
  advances_deducted: 0, other_deductions: 0, net_salary: 30000, ...over,
}) as Parameters<typeof createPayrollRecord>[0]

/** CQID900 took ₹10,000 in November and ₹4,000 in December. CQID901 took ₹6,000. */
function seed() {
  db.fail.clear(); db.seen.clear(); db.writes.length = 0
  db.tables = {
    employees: [{ id: 'emp-1', cqid: 'CQID900' }, { id: 'emp-2', cqid: 'CQID901' }],
    payroll: [],
    salary_advances: [
      { id: 'adv-nov', employee_id: 'emp-1', amount: 10000, advance_date: '2026-11-05', created_at: '2026-11-05T06:00:00.000Z', reason: 'Medical', notes: null, repayment_type: 'deduct_from_salary', status: 'pending' },
      { id: 'adv-dec', employee_id: 'emp-1', amount: 4000, advance_date: '2026-12-02', created_at: '2026-12-02T06:00:00.000Z', reason: 'Travel', notes: 'Paid in cash', repayment_type: 'deduct_from_salary', status: 'pending' },
      { id: 'adv-old', employee_id: 'emp-1', amount: 5000, advance_date: '2026-06-01', created_at: '2026-06-01T06:00:00.000Z', reason: 'Festival', notes: null, repayment_type: 'deduct_from_salary', status: 'repaid' },
      { id: 'adv-other', employee_id: 'emp-2', amount: 6000, advance_date: '2026-12-03', created_at: '2026-12-03T06:00:00.000Z', reason: 'Rent', notes: null, repayment_type: 'deduct_from_salary', status: 'pending' },
    ],
  }
}

beforeEach(() => { seed(); vi.clearAllMocks() })

describe('a payslip made by hand', () => {
  it('a part deduction recovers that part only: the balance stays pending', async () => {
    const res = await createPayrollRecord(payslip({ advances_deducted: 2000, net_salary: 28000 }))
    expect(res.ok).toBe(true)
    expect(db.tables.payroll).toHaveLength(1)
    expect(brief()).toEqual([
      'adv-nov: 8000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending',
      'salary_advances-new-5: 2000 repaid',
    ])
    // The two rows of the November advance still add up to what was given.
    const part = advance('salary_advances-new-5')
    expect(part).toMatchObject({ employee_id: 'emp-1', advance_date: '2026-11-05', reason: 'Medical', repayment_type: 'deduct_from_salary' })
    expect(part.notes).toBe('Part of the advance of 2026-11-05, recovered from the Dec 2026 payslip.')
    expect(advance('adv-nov').notes).toBe('Part of this advance was recovered from the Dec 2026 payslip. The amount shown is what is still to recover.')
    expect(res.data?.note).toBe('Only part of the ₹10,000 advance of 2026-11-05 was recovered. ₹8,000 stays pending for a later payslip.')
    expect(res.warning).toBeUndefined()
  })

  it('keeps amounts out of the notes: an advance amount is hidden from people who may not see pay', async () => {
    await createPayrollRecord(payslip({ advances_deducted: 2000, net_salary: 28000 }))
    const notes = advances().map(a => String(a.notes ?? '')).join(' | ')
    expect(notes).toContain('recovered from the Dec 2026 payslip')
    // None of the amounts involved: what was given, what was recovered, what is left.
    expect(notes).not.toMatch(/₹|10,?000|8,?000|2,?000/)
  })

  it('tells the page what changed, so its list of advances is right without a reload', async () => {
    const res = await createPayrollRecord(payslip({ advances_deducted: 11000, net_salary: 19000 }))
    expect(res.data?.advances).toMatchObject({
      repaidIds: ['adv-nov'],
      reduced: [{ id: 'adv-dec', amount: 3000, notes: expect.stringContaining('Paid in cash\nPart of this advance was recovered') }],
      added: [{ amount: 1000, status: 'repaid', employee: { cqid: 'CQID900' } }],
    })
    expect(brief()).toEqual([
      'adv-nov: 10000 repaid', 'adv-dec: 3000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending',
      'salary_advances-new-5: 1000 repaid',
    ])
  })

  it('the full amount repays every pending advance of that employee, and no one else\'s', async () => {
    const res = await createPayrollRecord(payslip({ advances_deducted: 14000, net_salary: 16000 }))
    expect(res).toMatchObject({ ok: true, data: { advances: { repaidIds: ['adv-nov', 'adv-dec'], reduced: [], added: [] } } })
    expect(res.data?.note).toBeUndefined()
    expect(brief()).toEqual(['adv-nov: 10000 repaid', 'adv-dec: 4000 repaid', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
  })

  it('a later part deduction carries on from the balance', async () => {
    await createPayrollRecord(payslip({ advances_deducted: 2000, net_salary: 28000 }))
    await createPayrollRecord(payslip({ month: 1, year: 2027, advances_deducted: 8000, net_salary: 22000 }))
    expect(brief()).toEqual([
      'adv-nov: 8000 repaid', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending',
      'salary_advances-new-5: 2000 repaid',
    ])
    // ₹10,000 given in November: ₹2,000 + ₹8,000 recovered.
    const november = advances().filter(a => a.advance_date === '2026-11-05')
    expect(november.reduce((s, a) => s + Number(a.amount), 0)).toBe(10000)
    expect(november.every(a => a.status === 'repaid')).toBe(true)
  })

  it('a deduction with no advance behind it is still allowed, and says so', async () => {
    const res = await createPayrollRecord(payslip({ employee_id: 'emp-2', advances_deducted: 9000, net_salary: 21000 }))
    expect(res.ok).toBe(true)
    expect(advance('adv-other').status).toBe('repaid')
    expect(res.data?.note).toBe('₹9,000 was deducted as advance, but only ₹6,000 of advances were pending, so ₹3,000 is not set against any advance.')

    seed()
    advances().length = 0
    const none = await createPayrollRecord(payslip({ advances_deducted: 500, net_salary: 29500 }))
    expect(none.data?.note).toBe('₹500 was deducted as advance, but this employee has no pending advance here, so no advance was marked as recovered.')
  })

  it('no deduction: the advances are not read or touched', async () => {
    const res = await createPayrollRecord(payslip())
    expect(res).toMatchObject({ ok: true, data: { advances: { repaidIds: [], reduced: [], added: [] } } })
    expect(db.seen.get('salary_advances.GET')).toBeUndefined()
    expect(db.writes).toEqual(['payroll.POST'])
  })

  it('refuses a negative deduction', async () => {
    const res = await createPayrollRecord(payslip({ advances_deducted: -500, net_salary: 30500 }))
    expect(res).toEqual({ ok: false, error: 'The advance deduction cannot be negative.' })
    expect(db.writes).toEqual([])
  })

  it('refuses a deduction bigger than the payslip pays: the net stops at 0, so the rest would only look recovered', async () => {
    // ₹14,000 is pending. The payslip pays ₹9,000 before advances.
    const res = await createPayrollRecord(payslip({ base_salary: 9000, advances_deducted: 14000, net_salary: 0 }))
    expect(res).toEqual({
      ok: false,
      error: 'The payslip was not saved: the advance deduction (₹14,000) is more than this payslip pays before it (₹9,000). Deduct ₹9,000 or less. The rest of the advance stays pending for a later payslip.',
    })
    expect(db.writes).toEqual([])
    expect(db.seen.get('salary_advances.GET')).toBeUndefined()

    // Deducting what it does pay recovers that much and leaves the rest pending.
    const ok = await createPayrollRecord(payslip({ base_salary: 9000, advances_deducted: 9000, net_salary: 0 }))
    expect(ok.ok).toBe(true)
    expect(brief()).toEqual([
      'adv-nov: 1000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending',
      'salary_advances-new-5: 9000 repaid',
    ])
  })

  it('counts commission and other deductions in what the payslip pays', async () => {
    // 30,000 + 2,000 − 5,000 = 27,000 before advances
    const row = { commission_earned: 2000, other_deductions: 5000 }
    const over = await createPayrollRecord(payslip({ ...row, advances_deducted: 27000.01, net_salary: 0 }))
    expect(over).toMatchObject({ ok: false, error: expect.stringContaining('is more than this payslip pays before it (₹27,000)') })
    expect(db.writes).toEqual([])
    expect((await createPayrollRecord(payslip({ ...row, advances_deducted: 27000, net_salary: 0 }))).ok).toBe(true)
  })

  it('a payslip that pays nothing cannot deduct an advance', async () => {
    const res = await createPayrollRecord(payslip({ base_salary: 0, advances_deducted: 500, net_salary: 0 }))
    expect(res).toEqual({
      ok: false,
      error: 'The payslip was not saved: it pays nothing before advances, so no advance can be deducted from it. The advance stays pending for a later payslip.',
    })
    expect(db.writes).toEqual([])
  })

  it('saves nothing when the advances cannot be read', async () => {
    db.fail.set('salary_advances.GET', true)
    const res = await createPayrollRecord(payslip({ advances_deducted: 2000, net_salary: 28000 }))
    expect(res).toEqual({ ok: false, error: 'The payslip was not saved: the pending advances could not be read (salary_advances timed out).' })
    expect(db.writes).toEqual([])
    expect(db.tables.payroll).toEqual([])
  })

  it('saves nothing when an advance cannot be updated, and puts back the ones it had updated', async () => {
    // ₹11,000: the November advance in full (first update), then part of December's (second update, which fails).
    db.fail.set('salary_advances.PATCH', 2)
    const res = await createPayrollRecord(payslip({ advances_deducted: 11000, net_salary: 19000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toBe('The payslip was not saved. The advance could not be updated (salary_advances timed out).')
    expect(db.tables.payroll).toEqual([])
    expect(brief()).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
    expect(db.writes).not.toContain('payroll.POST')
  })

  it('puts the advances back when the payslip itself does not save', async () => {
    db.tables.payroll.push({ id: 'existing', employee_id: 'emp-1', month: 12, year: 2026 })
    const res = await createPayrollRecord(payslip({ advances_deducted: 11000, net_salary: 19000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toContain('duplicate key value')
    expect(db.tables.payroll).toHaveLength(1)
    expect(brief()).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
    expect(advance('adv-dec').notes).toBe('Paid in cash')
  })

  it('says exactly what is left when the advances cannot be put back either', async () => {
    db.tables.payroll.push({ id: 'existing', employee_id: 'emp-1', month: 12, year: 2026 })
    // Updates 1 and 2 recover the advances; 3 and 4 would put them back.
    db.fail.set('salary_advances.PATCH', 4)
    const res = await createPayrollRecord(payslip({ advances_deducted: 11000, net_salary: 19000 }))
    expect(res.ok).toBe(false)
    expect(res.error).toContain('duplicate key value')
    expect(res.error).toContain('The advances could not be put back as they were: the ₹4,000 advance of 2026-12-02 still reduced to ₹3,000.')
    expect(advance('adv-nov').status).toBe('pending')
  })

  it('stops when someone else settled the advance in the meantime', async () => {
    // The advance is read as pending, then repaid from another tab before this save writes.
    const real = db.fetch
    db.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const res = await real(input, init)
      if (String(input).includes('salary_advances') && (init.method || 'GET') === 'GET') advance('adv-nov').status = 'repaid'
      return res
    }) as typeof fetch
    try {
      const res = await createPayrollRecord(payslip({ advances_deducted: 14000, net_salary: 16000 }))
      expect(res).toEqual({ ok: false, error: 'The payslip was not saved. The pending advances changed while this was being saved. Reload the page and try again.' })
      expect(db.tables.payroll).toEqual([])
      // December's, which this save had marked repaid, is pending again.
      expect(advance('adv-dec').status).toBe('pending')
    } finally {
      db.fetch = real
    }
  })

  it('warns when only the record of the part recovered could not be written', async () => {
    db.fail.set('salary_advances.POST', true)
    const res = await createPayrollRecord(payslip({ advances_deducted: 2000, net_salary: 28000 }))
    expect(res.ok).toBe(true)
    expect(res.warning).toContain('the line that records the part recovered could not be written (salary_advances timed out)')
    expect(db.tables.payroll).toHaveLength(1)
    // What is still to recover is right.
    expect(advance('adv-nov')).toMatchObject({ amount: 8000, status: 'pending' })
  })
})

describe('Generate for the month', () => {
  const rows = (over: Row[] = [{}, {}]) => [
    { ...payslip({ advances_deducted: 14000, net_salary: 16000 }), status: 'pending' as const, ...over[0] },
    { ...payslip({ employee_id: 'emp-2', advances_deducted: 6000, net_salary: 24000 }), status: 'pending' as const, ...over[1] },
  ] as Parameters<typeof bulkGeneratePayroll>[0]

  it('repays the advances it deducted in full', async () => {
    const res = await bulkGeneratePayroll(rows())
    expect(res.ok).toBe(true)
    expect(db.tables.payroll).toHaveLength(2)
    expect(brief()).toEqual(['adv-nov: 10000 repaid', 'adv-dec: 4000 repaid', 'adv-old: 5000 repaid', 'adv-other: 6000 repaid'])
    expect(res.data?.advances?.repaidIds.sort()).toEqual(['adv-dec', 'adv-nov', 'adv-other'])
  })

  it('leaves an advance the page did not know of pending', async () => {
    // Added after the page was loaded, so the deduction does not include it.
    advances().push({ id: 'adv-late', employee_id: 'emp-2', amount: 1500, advance_date: '2026-12-20', created_at: '2026-12-20T06:00:00.000Z', reason: 'Fuel', notes: null, repayment_type: 'deduct_from_salary', status: 'pending' })
    const res = await bulkGeneratePayroll(rows())
    expect(res.ok).toBe(true)
    expect(advance('adv-other').status).toBe('repaid')
    expect(advance('adv-late')).toMatchObject({ amount: 1500, status: 'pending' })
  })

  it('refuses a deduction bigger than its payslip pays (an older copy of the page sent the whole advance)', async () => {
    // CQID901 earned ₹4,000 this month against a ₹6,000 advance.
    const res = await bulkGeneratePayroll(rows([{}, { base_salary: 4000, net_salary: 0 }]))
    expect(res).toEqual({ ok: false, error: 'Payroll was not generated: an advance deduction is more than its payslip pays before it. Reload the page and generate again.' })
    expect(db.writes).toEqual([])

    // What the page sends now: only what the payslip pays. The other ₹2,000 stays pending.
    const ok = await bulkGeneratePayroll(rows([{}, { base_salary: 4000, advances_deducted: 4000, net_salary: 0 }]))
    expect(ok.ok).toBe(true)
    expect(advance('adv-other')).toMatchObject({ amount: 2000, status: 'pending' })
    expect(advances().filter(a => a.employee_id === 'emp-2').map(a => `${a.amount} ${a.status}`)).toEqual(['2000 pending', '4000 repaid'])
  })

  it('refuses when the page is out of date and would take an advance off twice', async () => {
    // Recovered from another tab since this page was loaded.
    advance('adv-other').status = 'repaid'
    const res = await bulkGeneratePayroll(rows())
    expect(res.ok).toBe(false)
    expect(res.error).toBe('Payroll was not generated: the pending advances are no longer what this page shows for CQID901 (₹6,000 to deduct, ₹0 pending). Reload the page and generate again.')
    expect(db.tables.payroll).toEqual([])
    expect(db.writes).toEqual([])
  })

  it('saves nothing when the advances cannot be read, or cannot be updated', async () => {
    db.fail.set('salary_advances.GET', true)
    expect(await bulkGeneratePayroll(rows())).toMatchObject({ ok: false, error: expect.stringContaining('could not be read') })
    expect(db.writes).toEqual([])

    seed()
    db.fail.set('salary_advances.PATCH', 2)
    const res = await bulkGeneratePayroll(rows())
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('Payroll was not generated. The advance could not be marked as recovered') })
    expect(db.tables.payroll).toEqual([])
    expect(brief()).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
  })

  it('puts the advances back when the payslips do not save', async () => {
    db.fail.set('payroll.POST', true)
    const res = await bulkGeneratePayroll(rows())
    expect(res).toEqual({ ok: false, error: 'payroll timed out' })
    expect(brief()).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
  })

  it('payslips with no advance deduction leave the advances alone (the several-months generator)', async () => {
    const res = await bulkGeneratePayroll(rows([{ advances_deducted: 0, net_salary: 30000 }, { advances_deducted: 0, net_salary: 30000 }]))
    expect(res.ok).toBe(true)
    expect(db.seen.get('salary_advances.GET')).toBeUndefined()
    expect(db.writes).toEqual(['payroll.POST'])
    expect(brief()).toEqual(['adv-nov: 10000 pending', 'adv-dec: 4000 pending', 'adv-old: 5000 repaid', 'adv-other: 6000 pending'])
  })
})
