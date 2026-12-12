import { describe, expect, it } from 'vitest'
import { billTotals, BOOKS_SPLIT_FROM, entryBrandId, entryDepartmentId, filterRows, lineAmount, normalizeItems, PARENT_LINE, primaryClientBrand, summarize, toCsv } from './bill'

const CW = { id: 'cw', name: 'Cirqle Works', is_default: true }
const MEM = { id: 'mem', name: 'Memoura' }
const FLY = { id: 'fly', name: 'Cirqle Flyers' }
const brands = [CW, FLY, MEM]

describe('line items', () => {
  it('multiplies qty by rate to the paisa', () => {
    expect(lineAmount(3, 33.335)).toBe(100.01)
    expect(lineAmount('2', '149.50')).toBe(299)
  })

  it('drops nameless rows and fills the missing number', () => {
    const items = normalizeItems([
      { name: ' Frames ', qty: 4, rate: 250 },
      { name: '', qty: 9, rate: 9 },
      { name: 'Cutter', amount: 1800, is_reusable: true, category: 'Equipment' },
      { name: 'Glue', qty: -2, rate: 40 },
    ])
    expect(items).toEqual([
      { name: 'Frames', qty: 4, rate: 250, amount: 1000, category: null, is_reusable: false },
      { name: 'Cutter', qty: 1, rate: 1800, amount: 1800, category: 'Equipment', is_reusable: true },
      { name: 'Glue', qty: 1, rate: 40, amount: 40, category: null, is_reusable: false },
    ])
  })
})

describe('billTotals', () => {
  const items = [
    { amount: 1000 }, { amount: 500 }, { amount: 1500, is_reusable: true },
  ]

  it('paid = sum of items minus discount, and both are shown', () => {
    expect(billTotals(items, 300)).toMatchObject({ billTotal: 3000, discount: 300, paid: 2700 })
  })

  it('leaves reusable equipment out of the order cost, discount shared pro rata', () => {
    const t = billTotals(items, 300)
    expect(t.reusable).toBe(1350)
    expect(t.orderCost).toBe(1350)
    expect(t.reusable + t.orderCost).toBe(t.paid)
  })

  it('never lets the discount exceed the bill or go negative', () => {
    expect(billTotals(items, 9999)).toMatchObject({ discount: 3000, paid: 0, orderCost: 0 })
    expect(billTotals(items, -50)).toMatchObject({ discount: 0, paid: 3000 })
    expect(billTotals([], 10)).toEqual({ billTotal: 0, discount: 0, paid: 0, reusable: 0, orderCost: 0 })
  })
})

const SOCIAL = { id: 'social', name: 'Social Media', brand_id: null }
const GIFTS = { id: 'gifts', name: 'Personalised Gifts', brand_id: 'mem' }
const departments = [SOCIAL, GIFTS]
const ctx = { brands }

describe('brand of an entry', () => {
  it('no brand means the default brand', () => {
    expect(entryBrandId({}, ctx)).toBe('cw')
    expect(entryBrandId({ brand_id: null, client_id: null }, ctx)).toBe('cw')
  })

  it('an explicit brand wins, even over the client', () => {
    expect(entryBrandId({ brand_id: 'mem', client_id: 'c1' }, { brands, clientBrand: { c1: 'fly' } })).toBe('mem')
  })

  it("a client's money follows the client's brand", () => {
    expect(entryBrandId({ client_id: 'c1' }, { brands, clientBrand: { c1: 'fly' } })).toBe('fly')
    expect(entryBrandId({ client_id: 'unknown' }, { brands, clientBrand: { c1: 'fly' } })).toBe('cw')
  })

  it('an unknown brand id falls back to the default', () => {
    expect(entryBrandId({ brand_id: 'gone' }, ctx)).toBe('cw')
  })

  it("a department's entry is in the department's brand", () => {
    expect(entryBrandId({ department_id: 'gifts' }, { brands, departments })).toBe('mem')
    // A department with no brand of its own is the default brand's.
    expect(entryBrandId({ department_id: 'social', client_id: 'c1' }, { brands, departments, clientBrand: { c1: 'fly' } })).toBe('cw')
  })

  it('picks one brand for a client in several', () => {
    expect(primaryClientBrand(['mem'], brands)).toBe('mem')
    expect(primaryClientBrand(['mem', 'cw'], brands)).toBe('cw')
    expect(primaryClientBrand(['mem', 'fly'], brands)).toBe('fly')
    expect(primaryClientBrand([], brands)).toBe('cw')
  })
})

describe('department of an entry', () => {
  const c = { brands, departments, clientDept: { c1: 'social' } }
  it('its own department wins, then the client\'s, else none', () => {
    expect(entryDepartmentId({ department_id: 'gifts', client_id: 'c1' }, c)).toBe('gifts')
    expect(entryDepartmentId({ client_id: 'c1' }, c)).toBe('social')
    expect(entryDepartmentId({}, c)).toBeNull()
    expect(entryDepartmentId({ department_id: 'gone' }, c)).toBeNull()
  })
})

describe('the books split on 1 December 2026', () => {
  const c = { brands, departments, clientBrand: { c1: 'cw' }, clientDept: { c1: 'social' }, splitFrom: BOOKS_SPLIT_FROM }
  const rows = [
    // November and earlier: the parent company's, even when tagged.
    { type: 'inflow', amount_inr: 30000, entry_date: '2026-11-20', client_id: 'c1', category: { name: 'Invoice Payment' } },
    { type: 'outflow', amount_inr: 5000, entry_date: '2026-11-30', brand_id: 'mem', department_id: 'gifts', category: { name: 'Materials' } },
    // December on: split.
    { type: 'inflow', amount_inr: 20000, entry_date: '2026-12-01', client_id: 'c1', category: { name: 'Invoice Payment' } },
    { type: 'outflow', amount_inr: 2490, entry_date: '2026-12-06', brand_id: 'mem', category: { name: 'Business Purchases' } },
    { type: 'outflow', amount_inr: 800, entry_date: '2026-12-08', department_id: 'gifts', category: { name: 'Printing' } },
    { type: 'outflow', amount_inr: 9000, entry_date: '2026-12-10', category: { name: 'Rent' } },
  ]

  it('is the first of December', () => {
    expect(BOOKS_SPLIT_FROM).toBe('2026-12-01')
  })

  it('an entry before the split has no brand and no department', () => {
    expect(entryBrandId(rows[1], c)).toBeNull()
    expect(entryDepartmentId(rows[1], c)).toBeNull()
    expect(entryBrandId(rows[2], c)).toBe('cw')
  })

  it('a brand shows only its entries since the split', () => {
    const mem = summarize(filterRows(rows, { brandId: 'mem' }, c), c)
    expect(mem).toMatchObject({ income: 0, expense: 3290, count: 2 })
    const cw = summarize(filterRows(rows, { brandId: 'cw' }, c), c)
    expect(cw).toMatchObject({ income: 20000, expense: 9000, net: 11000 })
  })

  it('All brands is the parent company: everything, with the earlier months as one line', () => {
    const all = summarize(rows, c)
    expect(all).toMatchObject({ income: 50000, expense: 17290, net: 32710 })
    expect(all.byBrand.map(b => [b.name, b.net])).toEqual([
      [PARENT_LINE, 25000],
      ['Cirqle Works', 11000],
      ['Memoura', -3290],
    ])
    expect(all.byBrand.reduce((t, b) => t + b.net, 0)).toBe(all.net)
  })

  it('splits the months since by department', () => {
    const all = summarize(rows, c)
    expect(all.byDepartment.map(d => [d.name, d.income, d.expense])).toEqual([
      ['Social Media', 20000, 0],
      ['Personalised Gifts', 0, 800],
      ['No department', 0, 11490],
    ])
  })

  it('filters to one department', () => {
    expect(summarize(filterRows(rows, { departmentId: 'gifts' }, c), c)).toMatchObject({ expense: 800, count: 1 })
  })
})

describe('brand-wise totals', () => {
  const rows = [
    { type: 'inflow', amount_inr: 50000, entry_date: '2026-11-05', client_id: 'c1', category: { name: 'Invoice Payment' } },
    { type: 'outflow', amount_inr: 8000, entry_date: '2026-11-10', category: { name: 'Rent' } },
    { type: 'outflow', amount_inr: 2700, entry_date: '2026-11-12', brand_id: 'mem', category: { name: 'Materials' } },
    { type: 'outflow', amount_inr: 1300, entry_date: '2026-12-02', brand_id: 'mem', category: { name: 'Materials' } },
    { type: 'inflow', amount_inr: 4500, entry_date: '2026-12-03', brand_id: 'mem', category: { name: 'Sales' } },
    { type: 'outflow', amount_inr: 600, entry_date: '2026-12-04', brand_id: 'mem', category: null },
    // A transfer between own accounts: neither income nor expense.
    { type: 'outflow', amount_inr: 10000, entry_date: '2026-12-05', transfer_ref: 't1' },
    { type: 'inflow', amount_inr: 10000, entry_date: '2026-12-05', transfer_ref: 't1' },
    // A Memoura expense that bounced back: comes off expense, not new income.
    { type: 'inflow', amount_inr: 300, entry_date: '2026-12-06', brand_id: 'mem', reversal_of: 'x', category: { name: 'Materials' } },
  ]
  // No split date here: these check the brand arithmetic on its own.
  const c = { brands, clientBrand: { c1: 'cw' } }

  it('Memoura shows only its own totals', () => {
    const s = summarize(filterRows(rows, { brandId: 'mem' }, c), c)
    expect(s).toMatchObject({ income: 4500, expense: 4300, net: 200 })
    expect(s.byBrand).toHaveLength(1)
  })

  it("Cirqle Works' totals do not include Memoura", () => {
    const s = summarize(filterRows(rows, { brandId: 'cw' }, c), c)
    expect(s).toMatchObject({ income: 50000, expense: 8000, net: 42000 })
  })

  it('All brands is the sum of the brands, with one line each', () => {
    const s = summarize(rows, c)
    expect(s).toMatchObject({ income: 54500, expense: 12300, net: 42200 })
    expect(s.byBrand.map(b => [b.name, b.income, b.expense, b.net])).toEqual([
      ['Cirqle Works', 50000, 8000, 42000],
      ['Memoura', 4500, 4300, 200],
    ])
    expect(s.byBrand.reduce((t, b) => t + b.net, 0)).toBe(s.net)
  })

  it('groups expenses by category, largest first', () => {
    const s = summarize(filterRows(rows, { brandId: 'mem' }, ctx), ctx)
    expect(s.byCategory).toEqual([
      { category: 'Materials', total: 3700, count: 3 },
      { category: 'Uncategorised', total: 600, count: 1 },
    ])
  })

  it('gives monthly totals, oldest first', () => {
    const s = summarize(filterRows(rows, { brandId: 'mem' }, ctx), ctx)
    expect(s.byMonth).toEqual([
      { month: '2026-11', income: 0, expense: 2700, net: -2700 },
      { month: '2026-12', income: 4500, expense: 1600, net: 2900 },
    ])
  })

  it('honours the date range, both ends inclusive', () => {
    const s = summarize(filterRows(rows, { brandId: 'mem', from: '2026-12-02', to: '2026-12-04' }, ctx), ctx)
    expect(s).toMatchObject({ income: 4500, expense: 1900, net: 2600, count: 3 })
  })
})

describe('toCsv', () => {
  it('quotes commas and quotes, and defuses formulas', () => {
    expect(toCsv(['a', 'b'], [['x, y', 'say "hi"'], ['=SUM(A1)', -42]]))
      .toBe('a,b\r\n"x, y","say ""hi"""\r\n\'=SUM(A1),-42\r\n')
  })
})
