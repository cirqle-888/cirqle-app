import { describe, expect, it } from 'vitest'
import { buildClosing, closingBasis, COMPANY, exactRupees, openPoints, type ClosingAward, type ClosingInput, type ClosingInvoiceIn, type ClosingTaskIn } from './closing'
import type { DeptConfig } from './engine'

const unit = (id: string, over: Partial<DeptConfig> = {}): DeptConfig => ({
  id, name: id, slug: id, kind: 'department', color: null, categoryIds: [`cat-${id}`], revenueBasis: 'collected', sharesGeneralCosts: true,
  startsOn: '2026-12-01', endsOn: null, isActive: true, teamSeesResults: false, partners: [], members: [], ...over,
})
let n = 100
const task = (id: string, unitId: string, client: string, valueInr: number, scores: [string, number][] = [], over: Partial<ClosingTaskIn> = {}): ClosingTaskIn => ({
  id, number: ++n, title: `Work ${id}`, date: '2026-12-10', clientId: client, clientName: client, categoryId: `cat-${unitId}`, valueInr, finished: true,
  scores: scores.map(([employeeId, earnedInr]) => ({ employeeId, earnedInr })), ...over,
})
const invoice = (id: string, client: string, ownInr: number, lines: [string | null, string | null, number][], over: Partial<ClosingInvoiceIn> = {}): ClosingInvoiceIn => ({
  id, number: id, clientId: client, clientName: client, ownInr, lines: lines.map(([taskId, unitId, amount]) => ({ taskId, categoryId: unitId && `cat-${unitId}`, amount })),
  lastTaskOn: '2026-12-10', otherTasks: 0, mixedCurrency: false, ...over,
})
const award = (employeeId: string, basis: string, over: Partial<ClosingAward>): ClosingAward => ({
  employeeId, label: 'Role', basis, scopeKind: 'company', scopeId: null, percent: null, rateInr: null, earnedInr: 0, items: [], ...over,
})
const build = (o: Partial<ClosingInput>) => buildClosing({
  month: '2026-12', units: [unit('A', { partners: [{ employeeId: 'e1', cqid: 'P1', sharePct: 40 }, { employeeId: 'e2', cqid: 'P2', sharePct: 60 }] }), unit('B')],
  tasks: [], invoices: [], pinOfClient: new Map(), cqidOf: new Map([['e1', 'P1'], ['e2', 'P2'], ['e3', 'P3']]),
  awards: [], costs: new Map(), otherIncome: new Map(), fixedPay: [], ...o,
})

describe('buildClosing', () => {
  it('counts finished work at its price, takes pay out, and shares what is left', () => {
    const [a] = build({
      tasks: [task('t1', 'A', 'North', 1000, [['e1', 200], ['e3', 100]]), task('t2', 'A', 'South', 500, [['e3', 50]]), task('t3', 'A', 'South', 900, [], { finished: false })],
      costs: new Map([['A', [{ label: 'Software', amountInr: 150 }]]]),
    }).units
    expect([a.incomeInr, a.expenseInr, a.profitInr]).toEqual([1500, 500, 1000])
    expect(a.people).toEqual([
      { cqid: 'P1', payInr: 200, sharePct: 40, profitInr: 400, totalInr: 600 },
      { cqid: 'P2', payInr: 0, sharePct: 60, profitInr: 600, totalInr: 600 },
      { cqid: 'P3', payInr: 150, sharePct: null, profitInr: 0, totalInr: 150 },
    ])
    expect(a.unfinished).toBe(1)
  })

  it('says which finished tasks nobody is entered on, until somebody is', () => {
    const t = task('t1', 'A', 'North', 1000)
    const before = build({ tasks: [t, task('t2', 'A', 'North', 100, [['e3', 10]])] }).units[0]
    expect(before.missing).toBe(1)
    expect(before.tasks.find(x => x.id === 't1')).toMatchObject({ missing: true, who: [] })
    expect(openPoints(before)[0]).toContain('1 of 2 tasks has no contribution yet')
    const after = build({ tasks: [{ ...t, scores: [{ employeeId: 'e3', earnedInr: 300 }] }, task('t2', 'A', 'North', 100, [['e3', 10]])] }).units[0]
    expect(after.missing).toBe(0)
    expect(openPoints(after)).toEqual([])
    expect(after.profitInr).toBe(before.profitInr - 300)
  })

  it('takes an invoice in full, once, in the month of its last task', () => {
    const tasks = [task('t1', 'A', 'North', 800, [['e3', 80]]), task('t2', 'A', 'North', 800, [['e3', 80]])]
    const pack = invoice('INV-1', 'North', 5000, [['t1', 'A', 0], ['t2', 'A', 0], ['old', 'A', 4000], [null, null, 1000]], { otherTasks: 1 })
    const [a] = build({ tasks, invoices: [pack] }).units
    expect(a.income).toEqual([{ label: 'North', amountInr: 5000, tasks: 2, invoices: ['INV-1'], otherTasks: 1 }])
    expect(a.tasks[0]).toMatchObject({ valueInr: null, invoice: 'INV-1' })
    expect(closingBasis(a).some(b => b.includes('also covers 1 task from other months'))).toBe(true)

    const [later] = build({ tasks, invoices: [{ ...pack, lastTaskOn: '2027-01-05' }] }).units
    expect(later.incomeInr).toBe(0)
    expect(later.later).toBe(2)
    expect(later.expenseInr).toBe(160) // the work was still done this month
  })

  it('shows task prices when an invoice is only the sum of them', () => {
    const [a] = build({ tasks: [task('t1', 'A', 'North', 800)], invoices: [invoice('INV-1', 'North', 800, [['t1', 'A', 800]])] }).units
    expect(a.income[0].invoices).toEqual([])
    expect(a.tasks[0].valueInr).toBe(800)
  })

  it('splits an invoice between units by its lines, and a line with no service follows the rest', () => {
    const r = build({
      tasks: [task('t1', 'A', 'North', 300), task('t2', 'B', 'North', 100)],
      invoices: [invoice('INV-1', 'North', 800, [['t1', 'A', 300], ['t2', 'B', 100], [null, null, 400]])],
    })
    expect(r.units.map(u => u.incomeInr)).toEqual([600, 200])
  })

  it("puts a client's work where the client belongs, unless the invoice is assigned", () => {
    const pinOfClient = new Map([['North', 'cat-B']])
    const tasks = [task('t1', 'A', 'North', 300, [['e3', 30]])]
    const pinned = build({ tasks, pinOfClient })
    expect(pinned.units.map(u => [u.id, u.incomeInr])).toEqual([['B', 300]])
    const assigned = build({ tasks, pinOfClient, invoices: [invoice('INV-1', 'North', 300, [['t1', 'A', 300]], { override: 'A' })] })
    expect(assigned.units.map(u => [u.id, u.incomeInr, u.expenseInr])).toEqual([['A', 300, 30]])
    const none = build({ tasks, pinOfClient, invoices: [invoice('INV-1', 'North', 300, [['t1', 'A', 300]], { override: null })] })
    expect(none.units).toEqual([])
    expect(none.noUnitTasks).toBe(1)
  })

  it('warns about an invoice with lines in two currencies', () => {
    const [a] = build({ tasks: [task('t1', 'A', 'North', 300)], invoices: [invoice('INV-1', 'North', 900, [['t1', 'A', 900]], { mixedCurrency: true })] }).units
    expect(openPoints(a).some(o => o.includes('INV-1') && o.includes('two currencies'))).toBe(true)
  })

  it('works role pay out for each unit, collected pay as if everything were collected', () => {
    const r = build({
      tasks: [task('t1', 'A', 'North', 1000), task('t2', 'B', 'South', 400)],
      invoices: [invoice('INV-1', 'North', 2000, [['t1', 'A', 2000]])],
      awards: [
        award('e1', 'billing', { label: 'Manager', percent: 3, earnedInr: 42 }),
        award('e3', 'collected', { label: 'Accounts', percent: 1.5, earnedInr: 0 }),
        award('e2', 'clients_handled', { label: 'Clients', percent: 10, items: [{ label: 'South', refId: 'South' }] }),
      ],
    })
    const pay = (u: number, label: string) => r.units[u].expenses.find(e => e.label === label)?.amountInr
    expect([pay(0, 'Manager'), pay(1, 'Manager')]).toEqual([30, 12])
    expect([pay(0, 'Accounts'), pay(1, 'Accounts')]).toEqual([30, 6])
    expect([pay(0, 'Clients'), pay(1, 'Clients')]).toEqual([undefined, 40])
  })

  it('puts pay per item with the task it was for, and the rest with the whole company', () => {
    const t = task('t1', 'A', 'North', 1000)
    const r = build({
      tasks: [t],
      awards: [
        award('e3', 'activities', { label: 'Adding tasks', rateInr: 2, earnedInr: 6, items: [{ label: 'x', refId: 't1' }, { label: `#${t.number} Work` }, { label: 'an old task' }] }),
        award('e3', 'entries', { label: 'Entries', rateInr: 3, earnedInr: 9, items: [{ label: 'Rent' }] }),
      ],
    })
    expect(r.units[0].expenses).toEqual([{ cqid: 'P3', label: 'Adding tasks', detail: '2 × ₹2', amountInr: 4 }])
    expect(r.everyone.find(p => p.cqid === 'P3')).toEqual({
      cqid: 'P3', payInr: 15, profitInr: 0, totalInr: 15, parts: [{ unit: 'A', payInr: 4, profitInr: 0 }, { unit: COMPANY, payInr: 11, profitInr: 0 }],
    })
  })

  it('shares a salary between the units it is for, to the paisa', () => {
    const r = build({ fixedPay: [{ employeeId: 'e3', amountInr: 100.01, unitIds: ['A', 'B'] }] })
    expect(r.units.reduce((t, u) => t + u.expenseInr, 0)).toBeCloseTo(100.01, 2)
    expect(r.everyone.find(p => p.cqid === 'P3')!.payInr).toBe(100.01)
  })

  it('shares a loss the same way, and every unit adds up', () => {
    const r = build({ tasks: [task('t1', 'A', 'North', 100, [['e3', 333.33]])] })
    const [a] = r.units
    expect(a.profitInr).toBe(-233.33)
    expect(Math.round(a.people.reduce((t, p) => t + p.profitInr, 0) * 100) / 100).toBe(a.profitInr)
    expect(Math.round(r.everyone.reduce((t, p) => t + p.totalInr, 0) * 100) / 100).toBe(a.incomeInr)
  })
})

it('writes exact rupees', () => {
  expect([exactRupees(1234.5), exactRupees(1000), exactRupees(-0.5), exactRupees(123456.78, 'Rs ', '-')]).toEqual(['₹1,234.50', '₹1,000', '−₹0.50', 'Rs 1,23,456.78'])
})
