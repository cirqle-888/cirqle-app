import { describe, expect, it } from 'vitest'
import type { AllocationRow } from './allocate-load'
import { computeDepartmentShares, monthsBetween, type DeptConfig, type EngineCollection, type EngineEntry, type EngineInvoice, type EntryTag } from './engine'
import { buildUnitReport, clipRuns, onlyUnit, rupees, summaryText, type ReportInput } from './report'
import type { Allocation } from './suggest'

const unit = (id: string, over: Partial<DeptConfig> = {}): DeptConfig => ({
  id, name: id, slug: id, kind: 'department', color: null, categoryIds: [`cat-${id}`], revenueBasis: 'collected', sharesGeneralCosts: true,
  startsOn: '2026-12-01', endsOn: null, isActive: true, teamSeesResults: false, partners: [], members: [], ...over,
})
const entry = (id: string, date: string, amountInr: number, over: Partial<EngineEntry> = {}): EngineEntry => ({
  id, date, type: 'outflow', amountInr, description: null, categoryId: null, categoryName: null, serviceCategoryId: null, clientId: null,
  employeeId: null, reversalOf: null, isTransfer: false, isInvoiceReceipt: false, isPassThrough: false, ...over,
})
const invoice = (id: string, unitId: string, client: string, ownInr: number, status = 'paid', issueDate = '2026-12-01'): EngineInvoice => ({
  id, number: id, clientId: client, clientName: client, issueDate, status, ownInr, totalInr: ownInr, lines: [{ categoryId: `cat-${unitId}`, amount: ownInr }],
})

function input(o: {
  units: DeptConfig[]; invoices?: EngineInvoice[]; paid?: [string, string, number][]; entries?: EngineEntry[]
  suggest?: Record<string, Allocation>; tags?: [string, EntryTag][]; from?: string; to?: string
}): ReportInput {
  const collections: EngineCollection[] = (o.paid ?? []).map(([invoiceId, on, ownInr]) => ({ invoiceId, entryId: `r-${invoiceId}`, on, ownInr }))
  const tags = new Map(o.tags ?? [])
  const result = computeDepartmentShares({
    departments: o.units, months: monthsBetween(o.from ?? '2026-12-01', o.to ?? '2026-12-01'), invoices: o.invoices ?? [], collections,
    entries: o.entries ?? [], tags, generalCategoryIds: new Set(),
  })
  const rows: AllocationRow[] = (o.entries ?? []).map(e => {
    const k = result.classified.get(e.id)!
    const waiting = k.how === 'untagged'
    const a = o.suggest?.[e.id]
    return {
      entry: e, current: '', manual: tags.has(e.id), split: null, unitId: null,
      status: waiting ? 'waiting' : k.kind === 'dept' ? 'unit' : k.kind === 'general' ? 'general' : k.kind === 'split' ? 'split' : 'excluded',
      suggestion: waiting && a ? { allocation: a, reason: '', confidence: 'high' } : null,
    }
  })
  return { ledgers: result.ledgers, general: result.general, rows, noUnitRevenueInr: 0 }
}

describe('buildUnitReport', () => {
  const units = [unit('A', { partners: [{ employeeId: 'p1', cqid: 'P1', sharePct: 40 }, { employeeId: 'p2', cqid: 'P2', sharePct: 60 }] }), unit('B'), unit('C', { kind: 'brand' })]

  it('counts what was received, by client, and keeps what is only billed apart', () => {
    const r = buildUnitReport([input({
      units, invoices: [invoice('i1', 'A', 'North Shop', 3000), invoice('i2', 'B', 'South Shop', 1000), invoice('i3', 'B', 'East Shop', 700, 'sent'), invoice('i4', 'B', 'Draft Shop', 900, 'draft')],
      paid: [['i1', '2026-12-10', 3000], ['i2', '2026-12-11', 1000]],
    })])
    const [a, b, c] = r.units
    expect(a.revenueInr).toBe(3000)
    expect(a.clients).toEqual([{ label: 'North Shop', amountInr: 3000 }])
    expect([a.revenueSharePct, b.revenueSharePct, c.revenueSharePct]).toEqual([75, 25, 0])
    expect(b.waitingInr).toBe(700)
    expect(r.total).toEqual({ revenueInr: 4000, expenseInr: 0, resultInr: 4000, waitingInr: 700 })
  })

  it('places waiting payments where the app suggests, and the totals still add up', () => {
    const r = buildUnitReport([input({
      units, invoices: [invoice('i1', 'A', 'North Shop', 3000)], paid: [['i1', '2026-12-10', 3000]],
      entries: [
        entry('s', '2026-12-15', 1000, { categoryName: 'Salary', description: 'Salary — someone', employeeId: 'p1' }),
        entry('m', '2026-12-16', 200, { categoryName: 'Business Purchases' }),
        entry('g', '2026-12-17', 100, { categoryName: 'Communication & Utilities' }),
        entry('loan', '2026-12-18', 5000, { type: 'inflow', categoryName: 'Loan Received' }),
        entry('odd', '2026-12-19', 50, { categoryName: 'Travel & Commute' }),
      ],
      suggest: {
        s: { kind: 'split', parts: [{ unitId: 'A', share: 3 }, { unitId: 'B', share: 1 }] },
        m: { kind: 'unit', unitId: 'C' }, g: { kind: 'general' }, loan: { kind: 'exclude' },
      },
    })])
    const [a, b, c] = r.units
    expect(a.expenses).toEqual([{ label: 'Team pay', amountInr: 750 }, { label: 'Shared costs', amountInr: 33.34 }])
    expect(b.expenseInr).toBe(283.33)
    expect(c.expenses[0]).toEqual({ label: 'Business Purchases', amountInr: 200 })
    expect(r.total.expenseInr).toBe(1300)
    expect(r.total.resultInr).toBe(1700)
    expect(r.autoPlacedInr).toBe(1300)
    expect(r.unplaced).toEqual({ count: 1, amountInr: 50 })
    expect(a.partners.map(p => p.cqid)).toEqual(['P1', 'P2'])
    expect(a.partners[0].amountInr + a.partners[1].amountInr).toBeCloseTo(a.resultInr, 2)
  })

  it('an allocation made by hand wins, and is not called automatic', () => {
    const r = buildUnitReport([input({
      units, entries: [entry('m', '2026-12-16', 200, { categoryName: 'Business Purchases' })],
      tags: [['m', { departmentId: 'B', isGeneral: false, isExcluded: false }]], suggest: { m: { kind: 'unit', unitId: 'C' } },
    })])
    expect(r.units[1].expenses).toEqual([{ label: 'Business Purchases', amountInr: 200 }])
    expect(r.units[2].expenseInr).toBe(0)
    expect(r.autoPlacedInr).toBe(0)
  })

  it('a returned payment cancels the one it returns', () => {
    const r = buildUnitReport([input({
      units, entries: [entry('m', '2026-12-16', 200, { categoryName: 'Business Purchases' }), entry('back', '2026-12-20', 200, { type: 'inflow', reversalOf: 'm', categoryName: 'Business Purchases' })],
      suggest: { m: { kind: 'unit', unitId: 'C' } },
    })])
    expect(r.units[2]).toMatchObject({ revenueInr: 0, expenseInr: 0, resultInr: 0, expenses: [] })
  })

  it('a unit that starts later takes nothing before it starts', () => {
    const late = [unit('A'), unit('B', { startsOn: '2027-01-01' })]
    const r = buildUnitReport([input({
      units: late, to: '2027-01-01',
      entries: [entry('d', '2026-12-05', 100, { categoryName: 'Online Spend' }), entry('j', '2027-01-05', 100, { categoryName: 'Online Spend' })],
      suggest: { d: { kind: 'general' }, j: { kind: 'general' } },
    })])
    expect(r.units.map(u => u.expenseInr)).toEqual([150, 50])
  })

  it('adds up runs of months that are apart', () => {
    const one = (m: string) => input({ units, invoices: [invoice(`i${m}`, 'A', 'North Shop', 500, 'paid', `${m}-01`)], paid: [[`i${m}`, `${m}-10`, 500]], from: `${m}-01`, to: `${m}-01` })
    const r = buildUnitReport([one('2026-12'), one('2027-02')])
    expect(r.units[0].clients).toEqual([{ label: 'North Shop', amountInr: 1000 }])
    expect(r.total.revenueInr).toBe(1000)
  })

  it('shows shares of the profit only when none is at a loss', () => {
    const paid: [string, string, number][] = [['i1', '2026-12-10', 300], ['i2', '2026-12-10', 100]]
    const invoices = [invoice('i1', 'A', 'N', 300), invoice('i2', 'B', 'S', 100)]
    expect(buildUnitReport([input({ units, invoices, paid })]).units.map(u => u.profitSharePct)).toEqual([75, 25, 0])
    const loss = buildUnitReport([input({ units, invoices, paid, entries: [entry('m', '2026-12-16', 20)], suggest: { m: { kind: 'unit', unitId: 'C' } } })])
    expect(loss.units.map(u => u.profitSharePct)).toEqual([null, null, null])
  })
})

describe('onlyUnit', () => {
  it("carries nothing of the others, not even the unit's share of the whole", () => {
    const r = buildUnitReport([input({ units: [unit('A'), unit('B')], invoices: [invoice('i1', 'A', 'N', 300), invoice('i2', 'B', 'S', 100)], paid: [['i1', '2026-12-10', 300], ['i2', '2026-12-10', 100]] })])
    const one = onlyUnit(r, 'B')
    expect(one.units.map(u => u.name)).toEqual(['B'])
    expect(one.units[0].revenueSharePct).toBeNull()
    expect(one.total.revenueInr).toBe(100)
    expect(onlyUnit(r, 'nobody')).toBe(r)
  })
})

describe('words', () => {
  it('reads like a person would say it', () => {
    const r = buildUnitReport([input({ units: [unit('A'), unit('B')], invoices: [invoice('i1', 'A', 'N', 300), invoice('i2', 'B', 'S', 100, 'sent')], paid: [['i1', '2026-12-10', 300]] })])
    expect(summaryText(r)).toEqual([
      'All departments and brands received ₹300 and spent ₹0: a profit of ₹300.', 'A brought in the most: 100% of the revenue.', '₹100 more is billed to clients and not received yet.',
    ])
  })
  it('rupees', () => {
    expect([rupees(123456.4), rupees(-1225.74), rupees(-0.2), rupees(-5, 'Rs ', '-')]).toEqual(['₹1,23,456', '−₹1,226', '₹0', '-Rs 5'])
  })
})

describe('clipRuns', () => {
  it('starts in December 2026 and ends this month', () => {
    expect(clipRuns(null, '2027-01')).toEqual([{ from: '2026-12', to: '2027-01' }])
    expect(clipRuns([{ from: '2026-10', to: '2027-05' }], '2027-01')).toEqual([{ from: '2026-12', to: '2027-01' }])
    expect(clipRuns([{ from: '2026-10', to: '2026-11' }], '2027-01')).toEqual([])
  })
})
