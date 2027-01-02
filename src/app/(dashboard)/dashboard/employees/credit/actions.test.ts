import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The credit page's one write, and the read it is checked against, on a small
 * stand-in for the database: tables of made-up rows, every insert recorded.
 */
type Row = Record<string, unknown>
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  errors: {} as Record<string, { code?: string; message: string }>,
  inserted: [] as { table: string; row: Row }[],
}))
const who = vi.hoisted(() => ({ loadCurrentUser: vi.fn(async (): Promise<unknown> => null) }))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/permissions/check', () => who)
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      const tests: ((r: Row) => boolean)[] = []
      const answer = () => db.errors[table]
        ? { data: null, error: db.errors[table] }
        : { data: (db.tables[table] ?? []).filter(r => tests.every(t => t(r))), error: null }
      const q = {
        select: () => q, order: () => q, range: () => q,
        eq: (c: string, v: unknown) => { tests.push(r => r[c] === v); return q },
        in: (c: string, v: unknown[]) => { tests.push(r => v.includes(r[c])); return q },
        maybeSingle: async () => { const a = answer(); return { data: a.data?.[0] ?? null, error: a.error } },
        insert: async (row: Row) => {
          if (db.errors[table]) return { error: db.errors[table] }
          db.inserted.push({ table, row })
          return { error: null }
        },
        then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no),
      }
      return q
    },
  }),
}))

import { addEmployeeCreditLine, type AddCreditInput } from './actions'
import { creditCaps, readEmployeeCredit } from '@/lib/employees/credit'
import { createAdminClient } from '@/lib/supabase/admin'

const E1 = '00000000-0000-4000-8000-000000000001'
const staff = (...keys: string[]) => ({ employeeId: 'office', isAdmin: false, isViewAs: false, permissions: new Set(keys) })
const entry = (over: Partial<AddCreditInput> = {}): AddCreditInput =>
  ({ employeeId: E1, kind: 'paid_for_company', amount: 4713.55, date: '2026-12-20', notes: ' ChatGPT ', ...over })

beforeEach(() => {
  db.tables = {
    employees: [{ id: E1 }],
    credit_ledger: [
      { id: 'c1', entity_id: E1, credit_type: 'given', amount: 1000, credit_date: '2026-10-01', notes: 'office note' },
      { id: 'c2', entity_id: null, credit_type: 'given', amount: 5000, credit_date: '2026-10-02', notes: null },
    ],
    salary_advances: [
      { id: 's1', employee_id: E1, amount: 2000, advance_date: '2026-11-01', reason: 'Medical', status: 'pending' },
      { id: 's2', employee_id: E1, amount: 900, advance_date: '2026-09-01', reason: 'Old', status: 'repaid' },
    ],
    employee_paid_for_company: [{ id: 'p1', employee_id: E1, entry_type: 'paid_for_company', amount: 300, entry_date: '2026-12-01', notes: 'SIM' }],
  }
  db.errors = {}
  db.inserted = []
  who.loadCurrentUser.mockResolvedValue(staff('payroll.view', 'payroll.view_amounts', 'payroll.edit'))
})

describe('who may do what', () => {
  it('everyone\'s credit needs payroll.view and the amounts; adding needs payroll.edit', () => {
    expect(creditCaps(staff('payroll.view') as never).seesEveryone).toBe(false)
    expect(creditCaps(staff('payroll.view', 'payroll.view_amounts') as never)).toEqual({ seesEveryone: true, canAdd: false })
    expect(creditCaps({ ...staff('payroll.edit'), isViewAs: true } as never).canAdd).toBe(false)
    expect(creditCaps(null)).toEqual({ seesEveryone: false, canAdd: false })
  })

  it('saves nothing without payroll.edit, signed out, or while viewing as someone else', async () => {
    for (const user of [staff('payroll.view', 'payroll.view_amounts'), null, { ...staff('payroll.edit'), isViewAs: true }]) {
      who.loadCurrentUser.mockResolvedValueOnce(user)
      expect((await addEmployeeCreditLine(entry())).ok).toBe(false)
    }
    expect(db.inserted).toEqual([])
  })
})

describe('addEmployeeCreditLine', () => {
  it('money given to the company goes in its own table, never in credit_ledger', async () => {
    expect(await addEmployeeCreditLine(entry())).toEqual({ ok: true })
    expect(db.inserted).toEqual([{ table: 'employee_paid_for_company', row: {
      employee_id: E1, entry_type: 'paid_for_company', amount: 4713.55, entry_date: '2026-12-20', notes: 'ChatGPT', created_by: 'office',
    } }])
  })

  it('credit taken goes in credit_ledger, as the Payroll Credits tab writes it', async () => {
    expect(await addEmployeeCreditLine(entry({ kind: 'given', amount: 250, notes: '' }))).toEqual({ ok: true })
    expect(db.inserted).toEqual([{ table: 'credit_ledger', row: {
      entity_type: 'employee', entity_id: E1, credit_type: 'given', amount: 250, credit_date: '2026-12-20', notes: null,
    } }])
  })

  it('refuses a return or a pay-back above what is open; a salary advance is not credit to return', async () => {
    expect(await addEmployeeCreditLine(entry({ kind: 'paid_back', amount: 301 }))).toMatchObject({ ok: false, error: expect.stringContaining('only ₹300') })
    expect(await addEmployeeCreditLine(entry({ kind: 'returned', amount: 1500 }))).toMatchObject({ ok: false, error: expect.stringContaining('only ₹1,000') })
    expect(db.inserted).toEqual([])
    expect((await addEmployeeCreditLine(entry({ kind: 'paid_back', amount: 300 }))).ok).toBe(true)
  })

  it('refuses what the form cannot send: a conversion, no date, no amount, nobody', async () => {
    for (const bad of [{ kind: 'converted_salary' as never }, { date: 'today' }, { amount: 0 }, { amount: NaN }, { employeeId: '' }, { employeeId: 'gone' }]) {
      expect((await addEmployeeCreditLine(entry(bad))).ok).toBe(false)
    }
    expect(db.inserted).toEqual([])
  })

  it('before the migration: says so for "gave", and "took" still saves', async () => {
    db.errors.employee_paid_for_company = { code: 'PGRST205', message: 'Could not find the table in the schema cache' }
    expect(await addEmployeeCreditLine(entry())).toMatchObject({ ok: false, error: expect.stringContaining('database update') })
    expect((await addEmployeeCreditLine(entry({ kind: 'given', amount: 10 }))).ok).toBe(true)
  })

  it('saves nothing when what is open cannot be read', async () => {
    db.errors.salary_advances = { message: 'timed out' }
    expect(await addEmployeeCreditLine(entry({ kind: 'returned', amount: 10 }))).toMatchObject({ ok: false, error: expect.stringContaining('Nothing was saved') })
    expect(db.inserted).toEqual([])
  })
})

describe('readEmployeeCredit', () => {
  const admin = () => createAdminClient() as never
  it('one person: credit, the pending advance only, and what they gave', async () => {
    const r = await readEmployeeCredit(admin(), E1)
    expect(r.lines.map(l => [l.id, l.kind, l.amountInr, l.notes])).toEqual([
      ['cl:c1', 'given', 1000, 'office note'], ['sa:s1', 'salary_advance', 2000, 'Medical'], ['pc:p1', 'paid_for_company', 300, 'SIM'],
    ])
    expect(r.unattributedInr).toBe(0)
  })
  it('leaves the office\'s notes out when asked', async () => {
    const r = await readEmployeeCredit(admin(), E1, { withNotes: false })
    expect(r.lines.map(l => l.notes)).toEqual([null, null, null])
  })
  it('everybody: credit with no employee on it is reported, not dropped', async () => {
    const r = await readEmployeeCredit(admin(), null)
    expect(r.unattributedInr).toBe(5000)
    expect(r.lines.some(l => l.id === 'cl:c2')).toBe(false)
  })
  it('a failed read is an error, never an empty list', async () => {
    db.errors.credit_ledger = { message: 'timed out' }
    expect((await readEmployeeCredit(admin(), E1)).error).toMatch(/could not be read/)
    db.errors = { employee_paid_for_company: { code: '42501', message: 'permission denied for table employee_paid_for_company' } }
    expect(await readEmployeeCredit(admin(), E1)).toMatchObject({ gaveNotSetUp: false, error: expect.stringMatching(/given to the company/) })
  })
  it('without the new table: credit taken still shows', async () => {
    db.errors.employee_paid_for_company = { code: '42P01', message: 'relation does not exist' }
    const r = await readEmployeeCredit(admin(), E1)
    expect(r).toMatchObject({ gaveNotSetUp: true, error: null })
    expect(r.lines).toHaveLength(2)
  })
})
