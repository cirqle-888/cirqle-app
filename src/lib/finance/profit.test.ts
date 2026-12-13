import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  composeProfit, expensesFromLines, monthBounds, DEFAULT_OVERHEAD_POLICY,
  computeMonthlyProfit, persistProfitSnapshot,
  type OverheadPolicy,
} from './profit'
import type { JournalLine } from './types'

let seq = 0
function line(over: Partial<JournalLine>): JournalLine {
  return {
    id: `l${++seq}`,
    date: '2026-07-10',
    scope: 'company',
    section: 'opex',
    accountCode: 'opex.rent',
    categoryId: 'c1',
    categoryName: 'Rent & Workspace',
    clientId: null,
    employeeId: null,
    bankAccountId: null,
    amountInr: -1000,
    description: null,
    isTransfer: false,
    ...over,
  }
}

describe('composeProfit', () => {
  it('subtracts contribution earnings, base salaries and expenses from revenue', () => {
    expect(composeProfit({
      revenueInr: 100_000, contributionInr: 40_000, baseSalariesInr: 20_000, expensesInr: 15_000,
    })).toBe(25_000)
  })

  it('goes negative in a loss month rather than clamping — the engine reports truth', () => {
    expect(composeProfit({
      revenueInr: 10_000, contributionInr: 8_000, baseSalariesInr: 5_000, expensesInr: 4_000,
    })).toBe(-7_000)
  })

  it('rounds to paise', () => {
    expect(composeProfit({
      revenueInr: 100.005, contributionInr: 0, baseSalariesInr: 0, expensesInr: 0,
    })).toBe(100.01)
  })
})

describe('expensesFromLines', () => {
  const policy = DEFAULT_OVERHEAD_POLICY

  it('sums outflow magnitudes in the included sections', () => {
    expect(expensesFromLines([
      line({ amountInr: -2000, accountCode: 'opex.rent' }),
      line({ amountInr: -1500, accountCode: 'opex.utilities' }),
      line({ amountInr: -500, section: 'cogs', accountCode: 'cogs.ad_spend' }),
    ], policy)).toBe(4000)
  })

  it('EXCLUDES opex.salaries by default — labour is already subtracted as contribution + base salaries', () => {
    expect(expensesFromLines([
      line({ amountInr: -2000, accountCode: 'opex.rent' }),
      line({ amountInr: -90_000, accountCode: 'opex.salaries' }),
    ], policy)).toBe(2000)
  })

  it('ignores sections outside the policy (financial, excluded, revenue)', () => {
    expect(expensesFromLines([
      line({ amountInr: -5000, section: 'financial', accountCode: 'financial.loan' }),
      line({ amountInr: -3000, section: 'excluded', accountCode: 'excluded.owner_drawings' }),
      line({ amountInr: 50_000, section: 'revenue', accountCode: 'revenue.services' }),
      line({ amountInr: -1000, accountCode: 'opex.rent' }),
    ], policy)).toBe(1000)
  })

  it('ignores unmapped categories (section null) and nets refunds in expense sections', () => {
    expect(expensesFromLines([
      line({ section: null, accountCode: null, amountInr: -9999 }),
      line({ amountInr: 400, accountCode: 'opex.rent' }), // refund
      line({ amountInr: -600, accountCode: 'opex.rent' }),
    ], policy)).toBe(200)
  })

  it('a reversed expense nets to zero, matching the Company P&L', () => {
    expect(expensesFromLines([
      line({ amountInr: -12_000, accountCode: 'opex.software' }),
      line({ amountInr: 12_000, accountCode: 'opex.software' }), // reversal
      line({ amountInr: -1000, accountCode: 'opex.rent' }),
    ], policy)).toBe(1000)
  })

  it('honours a custom policy that includes salaries', () => {
    const includeSalaries: OverheadPolicy = { ...DEFAULT_OVERHEAD_POLICY, excludeAccountCodes: [] }
    expect(expensesFromLines([
      line({ amountInr: -2000, accountCode: 'opex.rent' }),
      line({ amountInr: -8000, accountCode: 'opex.salaries' }),
    ], includeSalaries)).toBe(10_000)
  })
})

describe('monthBounds', () => {
  it('produces a half-open window matching the payroll task predicate', () => {
    expect(monthBounds(7, 2026)).toEqual({ start: '2026-07-01', nextStart: '2026-08-01' })
  })

  it('rolls over the year in December', () => {
    expect(monthBounds(12, 2026)).toEqual({ start: '2026-12-01', nextStart: '2027-01-01' })
  })
})

// ── Reads: a failed term is named, and never frozen ──────────────────────────

vi.mock('@/lib/supabase/page-rows', () => ({
  // One page is the whole table for these mocks; the real paging is covered by
  // src/lib/supabase/page-rows.test.ts.
  pageRows: vi.fn(async (query: PromiseLike<unknown>) => await query),
  pageRowsIn: vi.fn(async (makeQuery: (ids: string[]) => PromiseLike<unknown>, ids: string[]) =>
    ids?.length ? await makeQuery(ids) : { data: [] }),
}))

vi.mock('./journal', () => ({
  fetchJournalLines: vi.fn(async () => journal.lines()),
}))

/** What the mocked journal read does — swapped per test. */
const journal = { lines: (): JournalLine[] => [] }

type TableAnswer = { data?: unknown; error?: { message: string } | null }

/** A supabase-js stand-in: every chain resolves to its table's answer. */
function mockAdmin(tables: Record<string, TableAnswer>) {
  const inserts: { table: string; payload: Record<string, unknown> }[] = []
  const admin = {
    from(table: string) {
      const answer = { data: null, error: null, ...(tables[table] ?? { data: [] }) }
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'gte', 'lt', 'lte', 'is', 'in', 'eq', 'order', 'limit']) chain[m] = () => chain
      chain.maybeSingle = async () => ({ ...answer, data: Array.isArray(answer.data) ? answer.data[0] ?? null : answer.data })
      chain.insert = async (payload: Record<string, unknown>) => { inserts.push({ table, payload }); return { error: null } }
      chain.then = (resolve: (v: unknown) => unknown) => resolve(answer)
      return chain
    },
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { admin: admin as any, inserts }
}

const HEALTHY: Record<string, TableAnswer> = {
  tasks: { data: [
    { id: 't1', billing_amount_inr: 60_000, is_billable: true },
    { id: 't2', billing_amount_inr: 40_000, is_billable: true },
  ] },
  contribution_scores: { data: [{ earnings_inr: 30_000 }, { earnings_inr: 10_000 }] },
  payroll: { data: [{ base_salary: 20_000 }] },
  profit_snapshots: { data: null },
}

describe('computeMonthlyProfit', () => {
  beforeEach(() => {
    journal.lines = () => [line({ amountInr: -15_000 })]
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('computes every term and reports nothing incomplete when all reads succeed', async () => {
    const { admin } = mockAdmin(HEALTHY)
    const p = await computeMonthlyProfit(admin, 7, 2026)
    expect(p).toMatchObject({
      revenueInr: 100_000, contributionInr: 40_000, baseSalariesInr: 20_000, expensesInr: 15_000, profitInr: 25_000,
    })
    expect(p.incomplete).toBeUndefined()
  })

  it('names a term whose read returned { error } — supabase-js does not throw', async () => {
    const { admin } = mockAdmin({ ...HEALTHY, payroll: { data: null, error: { message: 'timeout' } } })
    const p = await computeMonthlyProfit(admin, 7, 2026)
    expect(p.incomplete).toEqual(['baseSalaries'])
    // Not the "no payroll drafted" fallback to current salaries.
    expect(p.baseSalariesInr).toBe(0)
  })

  it('marks contribution incomplete too when the task list failed — it is looked up from those ids', async () => {
    const { admin } = mockAdmin({ ...HEALTHY, tasks: { data: [], error: { message: 'timeout' } } })
    const p = await computeMonthlyProfit(admin, 7, 2026)
    expect(p.incomplete).toEqual(['revenue', 'contribution'])
  })

  it('names expenses when the journal read throws', async () => {
    journal.lines = () => { throw new Error('[finance/journal] timeout') }
    const { admin } = mockAdmin(HEALTHY)
    const p = await computeMonthlyProfit(admin, 7, 2026)
    expect(p.incomplete).toEqual(['expenses'])
  })
})

describe('persistProfitSnapshot', () => {
  beforeEach(() => {
    journal.lines = () => [line({ amountInr: -15_000 })]
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('stores the snapshot when every read succeeded', async () => {
    const { admin, inserts } = mockAdmin(HEALTHY)
    expect(await persistProfitSnapshot(admin, 7, 2026)).toEqual({ ok: true })
    expect(inserts).toHaveLength(1)
    expect(inserts[0].payload).toMatchObject({ month: 7, year: 2026, revenue_inr: 100_000, profit_inr: 25_000 })
  })

  it('REFUSES to store when a term could not be read — a snapshot is never re-frozen', async () => {
    const { admin, inserts } = mockAdmin({ ...HEALTHY, contribution_scores: { data: null, error: { message: 'timeout' } } })
    const res = await persistProfitSnapshot(admin, 7, 2026)
    expect(res.ok).toBe(false)
    expect(res.incomplete).toEqual(['contribution'])
    expect(res.error).toMatch(/contribution/)
    expect(inserts).toHaveLength(0)
  })

  it('keeps an existing snapshot untouched', async () => {
    const { admin, inserts } = mockAdmin({ ...HEALTHY, profit_snapshots: { data: { id: 's1' } } })
    expect(await persistProfitSnapshot(admin, 7, 2026)).toEqual({ ok: true, skipped: 'exists' })
    expect(inserts).toHaveLength(0)
  })

  it('does not compute over a snapshot it could not look up', async () => {
    const { admin, inserts } = mockAdmin({ ...HEALTHY, profit_snapshots: { data: null, error: { message: 'timeout' } } })
    expect((await persistProfitSnapshot(admin, 7, 2026)).ok).toBe(false)
    expect(inserts).toHaveLength(0)
  })
})
