/**
 * The Profit & Loss report: one plain line per department and brand, made to
 * be shared with partners and the team (pure; no database).
 *
 *   revenue    Cirqle's own revenue that was RECEIVED, plus other income —
 *              the basis of every unit's agreement (lib/units/engine).
 *   expenses   what the Cash Book says the unit cost: its team's pay, its own
 *              purchases and its equal part of shared costs.
 *   result     revenue − expenses, and each partner's part of it.
 *
 * Most Cash Book payments are not allocated by hand the day they are written,
 * and a report that left them out would show income with no costs. So a payment
 * still waiting is placed where the app suggests (lib/units/suggest — the same
 * suggestion the allocation page shows) and the report says how much was
 * placed that way. Nothing is saved: allocating by hand always wins.
 *
 * It is a document for other people: staff pay is one "Team pay" total per
 * unit, never a person's amount, and partners are CQIDs.
 */

import { round2 } from '@/lib/calculations/currency'
import type { AllocationRow } from './allocate-load'
import { partnerShares, splitSigned, type DeptLedger, type GeneralMonth, type UnitKind } from './engine'
import type { Allocation } from './suggest'

/** The report begins where the units do: 1 December 2026. */
export const REPORT_START = '2026-12'

export const TEAM_PAY = 'Team pay'
export const SHARED_COSTS = 'Shared costs'

export interface ReportLine { label: string; amountInr: number }

export interface ReportUnit {
  id: string
  slug: string
  name: string
  kind: UnitKind
  color: string | null
  revenueInr: number
  expenseInr: number
  resultInr: number
  /** Its part of all units' revenue, in percent. null when there is none. */
  revenueSharePct: number | null
  /** Its part of the total profit. null unless every unit is at or above zero. */
  profitSharePct: number | null
  /** Billed to clients in the period and not received yet (not in the revenue). */
  waitingInr: number
  /** Who the revenue came from, largest first. */
  clients: ReportLine[]
  /** What the expenses were, largest first. */
  expenses: ReportLine[]
  partners: { cqid: string; sharePct: number; amountInr: number }[]
  /** How much of its expenses (and other income) was placed by suggestion. */
  autoInr: number
}

export interface UnitReport {
  units: ReportUnit[]
  total: { revenueInr: number; expenseInr: number; resultInr: number; waitingInr: number }
  /** Money placed by suggestion, not confirmed in Cash Book allocation. */
  autoPlacedInr: number
  /** Payments nobody could place: in no unit, and not in the totals. */
  unplaced: { count: number; amountInr: number }
  /** Received on invoices that belong to no unit, and not in the totals. */
  noUnitRevenueInr: number
}

/** One run of months, as loadAllocation returns it. */
export interface ReportInput {
  ledgers: readonly DeptLedger[]
  general: readonly GeneralMonth[]
  rows: readonly AllocationRow[]
  noUnitRevenueInr: number
}

const OPEN_STATUSES = new Set(['sent', 'partial', 'overdue'])
const SALARY = /\bsalar(y|ies)\b/i
const month = (d: string) => d.slice(0, 7)

interface Acc {
  ledger: DeptLedger
  revenue: number
  waiting: number
  clients: Map<string, number>
  expenses: Map<string, number>
  auto: number
}

const add = (m: Map<string, number>, k: string, v: number) => m.set(k, round2((m.get(k) ?? 0) + v))

/** The line an expense is shown on. A person's pay is only ever "Team pay". */
export function expenseLabel(e: { categoryName: string | null; description: string | null }, shared: boolean): string {
  if (SALARY.test(e.categoryName ?? '') || (!e.categoryName && SALARY.test(e.description ?? ''))) return TEAM_PAY
  if (shared) return SHARED_COSTS
  return e.categoryName?.trim() || 'Other'
}

export function buildUnitReport(inputs: readonly ReportInput[]): UnitReport {
  const acc = new Map<string, Acc>()
  const unplaced = { count: 0, amountInr: 0 }
  let noUnit = 0

  for (const input of inputs) {
    noUnit = round2(noUnit + input.noUnitRevenueInr)
    const reversalOf = new Map(input.rows.map(r => [r.entry.id, r.entry.reversalOf]))
    const runs = new Map<string, Set<string>>() // unit → months it runs in
    const splitIn = new Map(input.general.map(g => [g.month, g.splitBetween]))

    // ── What the engine already knows: income, and allocated payments ──
    for (const l of input.ledgers) {
      if (!l.department.isActive) continue
      const id = l.department.id
      runs.set(id, new Set(l.months.map(m => m.month)))
      const a = acc.get(id) ?? { ledger: l, revenue: 0, waiting: 0, clients: new Map(), expenses: new Map(), auto: 0 }
      acc.set(id, a)
      const income = l.total.incomeInr + l.total.otherIncomeInr
      a.revenue = round2(a.revenue + income)

      let named = 0
      for (const i of l.invoices) {
        if (OPEN_STATUSES.has(i.status)) a.waiting = round2(a.waiting + Math.max(0, i.ownInr - i.collectedInr))
        if (i.collectedInr === 0) continue
        add(a.clients, i.clientName?.trim() || 'Other clients', i.collectedInr)
        named = round2(named + i.collectedInr)
      }
      // Receipts that are on no invoice (tagged by hand), so the list adds up.
      if (round2(income - named) !== 0) add(a.clients, 'Other income', round2(income - named))

      let listed = 0
      for (const e of l.entries) {
        const back = e.type === 'inflow'
        if (back && !e.general && e.how !== 'reversal' && !reversalOf.get(e.entryId)) continue // other income, counted above
        const v = back ? -e.shareInr : e.shareInr
        add(a.expenses, expenseLabel(e, e.general), v)
        listed = round2(listed + v)
      }
      // Shared costs are split to the paisa as one pool, not entry by entry.
      const rest = round2(l.total.directCostsInr + l.total.generalCostsInr - listed)
      if (rest !== 0) add(a.expenses, SHARED_COSTS, rest)
    }

    // ── Payments still waiting: where the app suggests ──
    const placed = new Map<string, Allocation>()
    const place = (r: AllocationRow, a: Allocation, undo: boolean): boolean => {
      const e = r.entry
      const m = month(e.date)
      const parts = a.kind === 'unit' ? [{ unitId: a.unitId, share: 1 }]
        : a.kind === 'split' ? a.parts
        : a.kind === 'general' ? (splitIn.get(m) ?? []).map(unitId => ({ unitId, share: 1 }))
        : []
      const live = parts.filter(p => p.share > 0 && runs.get(p.unitId)?.has(m))
      if (!live.length) return false
      const amounts = splitSigned(Math.abs(e.amountInr), live.map(p => p.share))
      live.forEach((p, i) => {
        const u = acc.get(p.unitId)!
        if (!undo) u.auto = round2(u.auto + Math.abs(amounts[i]))
        if (e.type === 'inflow' && !undo && a.kind !== 'general') {
          u.revenue = round2(u.revenue + amounts[i])
          add(u.clients, 'Other income', amounts[i])
        } else {
          add(u.expenses, expenseLabel(e, a.kind === 'general'), e.type === 'inflow' ? -amounts[i] : amounts[i])
        }
      })
      return true
    }
    for (const r of input.rows) {
      if (r.status !== 'waiting') continue
      const a = r.suggestion?.allocation
      if (a?.kind === 'exclude') continue // a loan or capital: money moving, not a cost
      if (a && place(r, a, !!r.entry.reversalOf)) {
        placed.set(r.entry.id, a)
      } else {
        unplaced.count += 1
        unplaced.amountInr = round2(unplaced.amountInr + Math.abs(r.entry.amountInr))
      }
    }
    // A return of a payment placed above goes back to the same units.
    for (const r of input.rows) {
      if (r.status === 'waiting' || r.manual || !r.entry.reversalOf) continue
      const a = placed.get(r.entry.reversalOf)
      if (a) place(r, a, true)
    }
  }

  const units: ReportUnit[] = [...acc.values()].map(a => {
    const d = a.ledger.department
    const expenseInr = round2([...a.expenses.values()].reduce((t, v) => t + v, 0))
    const resultInr = round2(a.revenue - expenseInr)
    return {
      id: d.id, slug: d.slug, name: d.name, kind: d.kind, color: d.color,
      revenueInr: a.revenue, expenseInr, resultInr,
      revenueSharePct: null, profitSharePct: null, waitingInr: a.waiting,
      clients: lines(a.clients), expenses: lines(a.expenses),
      partners: partnerShares(resultInr, d.partners).map(p => ({ cqid: p.cqid, sharePct: p.sharePct, amountInr: p.amountInr })),
      autoInr: a.auto,
    }
  })
  const sum = (f: (u: ReportUnit) => number) => round2(units.reduce((t, u) => t + f(u), 0))
  const total = {
    revenueInr: sum(u => u.revenueInr), expenseInr: sum(u => u.expenseInr),
    resultInr: sum(u => u.resultInr), waitingInr: sum(u => u.waitingInr),
  }
  // A share of a total only means something when nothing in it is negative.
  const sharable = (f: (u: ReportUnit) => number, t: number) => t > 0 && units.every(u => f(u) >= 0)
  const byRevenue = sharable(u => u.revenueInr, total.revenueInr)
  const byProfit = sharable(u => u.resultInr, total.resultInr)
  for (const u of units) {
    if (byRevenue) u.revenueSharePct = pct1(u.revenueInr, total.revenueInr)
    if (byProfit) u.profitSharePct = pct1(u.resultInr, total.resultInr)
  }
  return { units, total, autoPlacedInr: sum(u => u.autoInr), unplaced, noUnitRevenueInr: noUnit }
}

const pct1 = (part: number, whole: number) => Math.round((part / whole) * 1000) / 10

function lines(m: Map<string, number>): ReportLine[] {
  return [...m].filter(([, v]) => Math.abs(v) >= 0.01).map(([label, amountInr]) => ({ label, amountInr }))
    .sort((a, b) => b.amountInr - a.amountInr)
}

/** Only one unit, for sharing with that unit's partners: no other unit's figures, and no share of the whole. */
export function onlyUnit(r: UnitReport, unitId: string | null): UnitReport {
  const u = unitId ? r.units.find(x => x.id === unitId) : null
  if (!u) return r
  return {
    units: [{ ...u, revenueSharePct: null, profitSharePct: null }],
    total: { revenueInr: u.revenueInr, expenseInr: u.expenseInr, resultInr: u.resultInr, waitingInr: u.waitingInr },
    autoPlacedInr: u.autoInr, unplaced: { count: 0, amountInr: 0 }, noUnitRevenueInr: 0,
  }
}

/** "₹1,234" / "−₹1,234": whole rupees, for reading. `sign` swaps the symbol (a PDF's fonts have no ₹). */
export function rupees(v: number, symbol = '₹', minus = '−'): string {
  const n = Math.round(Math.abs(v))
  return `${v < 0 && n > 0 ? minus : ''}${symbol}${n.toLocaleString('en-IN')}`
}

/** The report in two or three sentences, for the top of the page and the files. */
export function summaryText(r: UnitReport, money: (v: number) => string = rupees): string[] {
  const { total, units } = r
  const out = [
    `${units.length === 1 ? units[0].name : 'All departments and brands'} received ${money(total.revenueInr)} and spent ${money(total.expenseInr)}: ${
      total.resultInr < 0 ? `a loss of ${money(Math.abs(total.resultInr))}` : total.resultInr > 0 ? `a profit of ${money(total.resultInr)}` : 'no profit and no loss'}.`,
  ]
  if (units.length > 1) {
    const top = [...units].sort((a, b) => b.revenueInr - a.revenueInr)[0]
    if (top && top.revenueInr > 0) out.push(`${top.name} brought in the most${top.revenueSharePct != null ? `: ${top.revenueSharePct}% of the revenue` : ''}.`)
  }
  if (total.waitingInr > 0) out.push(`${money(total.waitingInr)} more is billed to clients and not received yet.`)
  return out
}

/** The runs of months the report may cover: nothing before it starts, nothing after this month. */
export function clipRuns(runs: readonly { from: string; to: string }[] | null, thisMonth: string): { from: string; to: string }[] {
  const last = thisMonth > REPORT_START ? thisMonth : REPORT_START
  if (!runs) return [{ from: REPORT_START, to: last }]
  return runs
    .map(r => ({ from: r.from < REPORT_START ? REPORT_START : r.from, to: r.to > last ? last : r.to }))
    .filter(r => r.from <= r.to)
}
