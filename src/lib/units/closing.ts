/**
 * The Closing Report: settle one month by the WORK DONE in it, paid for or not
 * (pure; no database).
 *
 * The Profit & Loss report (./report) counts money received. That cannot close
 * a month with a partner who is leaving: December's work is often paid in
 * January. Here, per department or brand:
 *
 *   income    the month's finished tasks at their price. Tasks on an invoice
 *             count as that invoice, in full, because that is what the client
 *             is charged (a package, a discount). An invoice that spans months
 *             counts once, in the month of its last task.
 *   expenses  everyone's pay for that work (contribution earnings, role pay,
 *             salary) and the month's own Cash Book costs. Pay that depends on
 *             money collected is worked out as if all of it were collected.
 *             Salaries PAID in the month are for earlier work and are left out.
 *   profit    income − expenses, shared by the unit's agreement.
 *
 * Which unit work belongs to: the invoice's own assignment, else the client's
 * department (Departments & Brands → Access), else the service's department.
 *
 * It is worked out from the books each time, so it changes as contributions
 * are added; `missing` says which tasks still have nobody on them. People are
 * CQIDs, never names.
 */

import { round2 } from '@/lib/calculations/currency'
import { categoryMap, partnerShares, runsIn, splitSigned, type DeptConfig, type UnitKind } from './engine'

export interface ClosingTaskIn {
  id: string
  number: number | null
  title: string | null
  /** YYYY-MM-DD */
  date: string
  clientId: string | null
  clientName: string | null
  categoryId: string | null
  valueInr: number
  finished: boolean
  scores: { employeeId: string; earnedInr: number }[]
}

export interface ClosingInvoiceIn {
  id: string
  number: string | null
  clientId: string | null
  clientName: string | null
  /** Cirqle's own revenue on it: fees and markups less discount, no pass-through, tax or old balance. */
  ownInr: number
  /** Whole invoice to one unit, or to none (null). Undefined = automatic. */
  override?: string | null
  lines: { categoryId: string | null; amount: number; taskId: string | null }[]
  /** Date of the newest live task on it. null = no tasks on it. */
  lastTaskOn: string | null
  /** Live tasks on it that are dated in other months. */
  otherTasks: number
  /** A line is in another currency than the invoice, so its total cannot be trusted. */
  mixedCurrency: boolean
}

/** One role award for the month (lib/ownership), with what it was counted on. */
export interface ClosingAward {
  employeeId: string
  label: string
  basis: string
  scopeKind: string
  scopeId: string | null
  percent: number | null
  /** ₹ per item, or a flat amount. */
  rateInr: number | null
  earnedInr: number
  items: { label: string; refId?: string; amountInr?: number }[]
}

export interface ClosingInput {
  /** YYYY-MM */
  month: string
  units: readonly DeptConfig[]
  tasks: readonly ClosingTaskIn[]
  invoices: readonly ClosingInvoiceIn[]
  /** client → the service category it is pinned to. */
  pinOfClient: ReadonlyMap<string, string>
  cqidOf: ReadonlyMap<string, string>
  awards: readonly ClosingAward[]
  /** unit → its Cash Book costs in the month, without anybody's pay. */
  costs: ReadonlyMap<string, readonly { label: string; amountInr: number }[]>
  /** unit → income that is on no invoice. */
  otherIncome: ReadonlyMap<string, number>
  /** Salary and bonus for the month, and the units it is shared between. */
  fixedPay: readonly { employeeId: string; amountInr: number; unitIds: readonly string[] }[]
}

export interface ClosingIncome {
  label: string
  amountInr: number
  tasks: number
  /** Invoices it was taken from in full. Empty = task prices. */
  invoices: string[]
  /** Tasks from other months those invoices also cover. */
  otherTasks: number
}

export interface ClosingExpense {
  /** null = not a person's pay. */
  cqid: string | null
  label: string
  detail: string
  amountInr: number
}

export interface ClosingPerson {
  cqid: string
  payInr: number
  /** null = not a partner. */
  sharePct: number | null
  profitInr: number
  totalInr: number
}

export interface ClosingTask {
  id: string
  number: number | null
  title: string
  date: string
  client: string
  who: string[]
  /** null = priced inside an invoice. */
  valueInr: number | null
  /** The invoice it is priced in, when it has no price of its own here. */
  invoice: string | null
  missing: boolean
}

export interface ClosingUnit {
  id: string
  slug: string
  name: string
  kind: UnitKind
  color: string | null
  incomeInr: number
  expenseInr: number
  profitInr: number
  income: ClosingIncome[]
  expenses: ClosingExpense[]
  people: ClosingPerson[]
  tasks: ClosingTask[]
  /** Finished tasks nobody is entered on: their pay is not in the figures yet. */
  missing: number
  /** Tasks dated in the month and not finished: not counted at all. */
  unfinished: number
  /** Tasks whose invoice goes on into a later month, and is counted there. */
  later: number
  /** Invoices whose total cannot be trusted (lines in two currencies). */
  checkInvoices: string[]
}

export interface ClosingEveryone {
  cqid: string
  payInr: number
  profitInr: number
  totalInr: number
  parts: { unit: string; payInr: number; profitInr: number }[]
}

export interface ClosingReport {
  month: string
  units: ClosingUnit[]
  everyone: ClosingEveryone[]
  /** Finished tasks in no unit: in nobody's figures. */
  noUnitTasks: number
}

/** Pay that belongs to no single unit. */
export const COMPANY = 'Whole company'

const monthOf = (d: string) => d.slice(0, 7)
const sum = <T,>(list: readonly T[], f: (x: T) => number) => round2(list.reduce((t, x) => t + f(x), 0))
const pctLabel = (v: number) => `${Number(v.toFixed(4))}%`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "₹1,234.50", or whole rupees without the paise. `symbol` is swapped for a PDF, whose fonts have no ₹. */
export function exactRupees(v: number, symbol = '₹', minus = '−'): string {
  const n = Math.abs(round2(v))
  const s = n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })
  return `${v < 0 && n > 0 ? minus : ''}${symbol}${s}`
}

interface Acc {
  income: Map<string, ClosingIncome>
  expenses: ClosingExpense[]
  /** employee → pay */
  pay: Map<string, number>
  tasks: ClosingTask[]
  worked: Map<string, { amount: number; tasks: number }>
  missing: number
  unfinished: number
  later: number
  check: Set<string>
}

export function buildClosing(input: ClosingInput): ClosingReport {
  const units = input.units.filter(u => runsIn(u, input.month))
  const byId = new Map(units.map(u => [u.id, u]))
  const unitOfCategory = categoryMap([...units], input.month)
  const cqid = (id: string) => input.cqidOf.get(id) ?? 'Unknown'
  const pinned = (clientId: string | null) => {
    const c = clientId ? input.pinOfClient.get(clientId) : undefined
    return (c && unitOfCategory.get(c)) || null
  }
  const acc = new Map<string, Acc>(units.map(u => [u.id, {
    income: new Map(), expenses: [], pay: new Map(), tasks: [], worked: new Map(), missing: 0, unfinished: 0, later: 0, check: new Set(),
  }]))
  const company = new Map<string, number>() // employee → pay in no unit
  const bump = (m: Map<string, number>, k: string, v: number) => m.set(k, round2((m.get(k) ?? 0) + v))

  const pay = (unitId: string | null, employeeId: string, label: string, detail: string, amountInr: number) => {
    if (amountInr === 0) return
    const a = unitId ? acc.get(unitId) : undefined
    if (!a) { bump(company, employeeId, amountInr); return }
    a.expenses.push({ cqid: cqid(employeeId), label, detail, amountInr })
    bump(a.pay, employeeId, amountInr)
  }
  const earn = (unitId: string, client: string | null, amountInr: number, more: Partial<ClosingIncome> = {}) => {
    const label = client?.trim() || 'Other clients'
    const m = acc.get(unitId)!.income
    const cur = m.get(label) ?? { label, amountInr: 0, tasks: 0, invoices: [], otherTasks: 0 }
    m.set(label, {
      label, amountInr: round2(cur.amountInr + amountInr), tasks: cur.tasks + (more.tasks ?? 0),
      invoices: [...cur.invoices, ...(more.invoices ?? [])], otherTasks: cur.otherTasks + (more.otherTasks ?? 0),
    })
  }

  // ── Which invoice a task is charged on, and when that invoice counts ──
  const invoiceOf = new Map<string, ClosingInvoiceIn>()
  for (const i of input.invoices) for (const l of i.lines) if (l.taskId && !invoiceOf.has(l.taskId)) invoiceOf.set(l.taskId, i)
  const counted = (i: ClosingInvoiceIn) => !i.lastTaskOn || monthOf(i.lastTaskOn) === input.month

  const assigned = (i: ClosingInvoiceIn | undefined): string | null | undefined =>
    i?.override === undefined ? undefined : i.override !== null && byId.has(i.override) ? i.override : null
  const unitOfTask = (t: ClosingTaskIn): string | null => {
    const a = assigned(invoiceOf.get(t.id))
    if (a !== undefined) return a
    return pinned(t.clientId) ?? (t.categoryId ? unitOfCategory.get(t.categoryId) ?? null : null)
  }
  const unitOf = new Map(input.tasks.map(t => [t.id, unitOfTask(t)]))

  // ── Income: invoices in full, and the tasks that are on none ──
  const done = input.tasks.filter(t => t.finished)
  /** Invoices that charge something other than the plain sum of this month's tasks. */
  const packaged = new Set<string>()
  for (const i of input.invoices) {
    if (!counted(i)) continue
    const own = done.filter(t => invoiceOf.get(t.id) === i)
    if (Math.abs(i.ownInr - sum(own, t => t.valueInr)) > 1 || i.otherTasks > 0) packaged.add(i.id)
    const a = assigned(i) ?? (i.override === undefined ? pinned(i.clientId) : null)
    const weights = new Map<string, number>()
    if (a) weights.set(a, 1)
    else if (i.override === undefined) {
      // A line with no service (an extra, a round-off) follows the rest of its invoice.
      for (const l of i.lines) {
        const u = l.categoryId ? unitOfCategory.get(l.categoryId) : undefined
        if (u) weights.set(u, (weights.get(u) ?? 0) + Math.max(0, l.amount))
      }
    }
    const ids = [...weights.keys()]
    const parts = splitSigned(i.ownInr, ids.map(k => weights.get(k)!))
    ids.forEach((u, n) => {
      const mine = own.filter(t => unitOf.get(t.id) === u).length
      if (parts[n] === 0 && mine === 0) return
      earn(u, i.clientName, parts[n], {
        tasks: mine, otherTasks: packaged.has(i.id) ? i.otherTasks : 0,
        invoices: packaged.has(i.id) ? [i.number ?? 'Invoice'] : [],
      })
      if (i.mixedCurrency) acc.get(u)!.check.add(i.number ?? 'An invoice')
    })
  }

  let noUnitTasks = 0
  for (const t of input.tasks) {
    const u = unitOf.get(t.id) ?? null
    if (!u) { if (t.finished) noUnitTasks += 1; continue }
    const a = acc.get(u)!
    if (!t.finished) { a.unfinished += 1; continue }
    const inv = invoiceOf.get(t.id)
    if (!inv) earn(u, t.clientName, t.valueInr, { tasks: 1 })
    else if (!counted(inv)) a.later += 1
    const who = [...new Set(t.scores.map(s => cqid(s.employeeId)))].sort()
    if (!who.length) a.missing += 1
    const inInvoice = !!inv && (!counted(inv) || packaged.has(inv.id))
    a.tasks.push({
      id: t.id, number: t.number, title: t.title?.trim() || 'Untitled', date: t.date, client: t.clientName?.trim() || 'Other clients',
      who, valueInr: inInvoice ? null : t.valueInr, invoice: inInvoice ? inv!.number ?? 'an invoice' : null, missing: !who.length,
    })
    for (const s of t.scores) {
      const w = a.worked.get(s.employeeId) ?? { amount: 0, tasks: 0 }
      a.worked.set(s.employeeId, { amount: round2(w.amount + s.earnedInr), tasks: w.tasks + 1 })
    }
  }
  for (const [u, v] of input.otherIncome) if (acc.has(u) && v !== 0) earn(u, 'Other income', v)
  const incomeOf = (u: string, clientName?: string) =>
    sum([...acc.get(u)!.income.values()].filter(i => clientName === undefined || i.label === clientName), i => i.amountInr)

  // ── Everyone's pay: the work itself, then roles, then salary ──
  for (const [u, a] of acc) for (const [e, w] of a.worked) pay(u, e, 'Work on tasks', plural(w.tasks, 'task'), w.amount)

  const taskById = new Map(input.tasks.map(t => [t.id, t]))
  const taskByNumber = new Map(input.tasks.filter(t => t.number != null).map(t => [String(t.number), t]))
  const taskOfItem = (i: ClosingAward['items'][number]) =>
    (i.refId ? taskById.get(i.refId) : undefined) ?? taskByNumber.get(/^#(\d+)\b/.exec(i.label)?.[1] ?? '')
  const clientName = new Map(input.tasks.filter(t => t.clientId).map(t => [t.clientId!, t.clientName?.trim() || 'Other clients']))
  const unitIds: (string | null)[] = [...units.map(u => u.id), null]

  for (const w of input.awards) {
    const percentOf = (pool: readonly ClosingTaskIn[], of: string) => {
      for (const u of unitIds) {
        const base = sum(pool.filter(t => (unitOf.get(t.id) ?? null) === u), t => t.valueInr)
        pay(u, w.employeeId, w.label, `${pctLabel(w.percent!)} of ${of} ${exactRupees(base)}`, round2((base * w.percent!) / 100))
      }
    }
    if (w.percent != null && w.basis === 'billing' && ['company', 'client', 'service_category'].includes(w.scopeKind)) {
      percentOf(done.filter(t => w.scopeKind === 'company' || (w.scopeKind === 'client' ? t.clientId : t.categoryId) === w.scopeId), 'task prices')
    } else if (w.percent != null && w.basis === 'clients_handled') {
      const theirs = new Set(w.items.map(i => i.refId))
      percentOf(done.filter(t => t.clientId && theirs.has(t.clientId)), "their clients' task prices")
    } else if (w.percent != null && w.basis === 'planned') {
      const planned = new Set(w.items.map(i => i.refId))
      percentOf(done.filter(t => planned.has(t.id)), 'the tasks they planned')
    } else if (w.percent != null && w.basis === 'collected' && ['company', 'client'].includes(w.scopeKind)) {
      // As if every rupee of the month's work were collected.
      for (const u of units) {
        const base = incomeOf(u.id, w.scopeKind === 'client' ? clientName.get(w.scopeId ?? '') ?? '' : undefined)
        pay(u.id, w.employeeId, w.label, `${pctLabel(w.percent)} of income ${exactRupees(base)}`, round2((base * w.percent) / 100))
      }
    } else if (w.basis === 'referrals') {
      for (const i of w.items) {
        const t = taskOfItem(i)
        pay(t ? unitOf.get(t.id) ?? null : null, w.employeeId, w.label, i.label, round2(i.amountInr ?? 0))
      }
    } else if (w.rateInr != null && w.items.length && ['activities', 'planned'].includes(w.basis)) {
      const count = new Map<string | null, number>()
      for (const i of w.items) {
        const t = taskOfItem(i)
        const u = t ? unitOf.get(t.id) ?? null : null
        count.set(u, (count.get(u) ?? 0) + 1)
      }
      for (const [u, n] of count) pay(u, w.employeeId, w.label, `${n} × ${exactRupees(w.rateInr)}`, round2(n * w.rateInr))
    } else {
      // Nothing that says whose work it was for: Cash Book entries, a flat amount.
      pay(null, w.employeeId, w.label, '', round2(w.earnedInr))
    }
  }

  for (const f of input.fixedPay) {
    const live = f.unitIds.filter(u => acc.has(u))
    if (!live.length) { pay(null, f.employeeId, 'Salary', '', round2(f.amountInr)); continue }
    const parts = splitSigned(f.amountInr, live.map(() => 1))
    live.forEach((u, i) => pay(u, f.employeeId, 'Salary', live.length > 1 ? `Its part, shared by ${live.length}` : 'Salary and bonus', parts[i]))
  }

  for (const [u, list] of input.costs) for (const c of list) acc.get(u)?.expenses.push({ cqid: null, label: c.label, detail: 'Cash Book', amountInr: c.amountInr })

  // ── Result, and who gets what ──
  const out = units.map((u): ClosingUnit => {
    const a = acc.get(u.id)!
    const incomeInr = incomeOf(u.id)
    const expenseInr = sum(a.expenses, e => e.amountInr)
    const profitInr = round2(incomeInr - expenseInr)
    const shares = partnerShares(profitInr, u.partners)
    const ids = [...new Set([...shares.map(s => s.employeeId), ...a.pay.keys()])]
    return {
      id: u.id, slug: u.slug, name: u.name, kind: u.kind, color: u.color, incomeInr, expenseInr, profitInr,
      income: [...a.income.values()].sort((x, y) => y.amountInr - x.amountInr),
      expenses: a.expenses.sort((x, y) => (x.cqid ?? '~').localeCompare(y.cqid ?? '~') || y.amountInr - x.amountInr),
      people: ids.map(id => {
        const s = shares.find(x => x.employeeId === id)
        const payInr = a.pay.get(id) ?? 0
        return { cqid: s?.cqid || cqid(id), payInr, sharePct: s?.sharePct ?? null, profitInr: s?.amountInr ?? 0, totalInr: round2(payInr + (s?.amountInr ?? 0)) }
      }).sort((x, y) => Number(x.sharePct == null) - Number(y.sharePct == null) || x.cqid.localeCompare(y.cqid)),
      tasks: a.tasks.sort((x, y) => x.client.localeCompare(y.client) || x.date.localeCompare(y.date) || (x.number ?? 0) - (y.number ?? 0)),
      missing: a.missing, unfinished: a.unfinished, later: a.later, checkInvoices: [...a.check],
    }
  })

  const everyone = new Map<string, ClosingEveryone>()
  const put = (who: string, unit: string, payInr: number, profitInr: number) => {
    const p = everyone.get(who) ?? { cqid: who, payInr: 0, profitInr: 0, totalInr: 0, parts: [] }
    p.payInr = round2(p.payInr + payInr); p.profitInr = round2(p.profitInr + profitInr); p.totalInr = round2(p.payInr + p.profitInr)
    p.parts.push({ unit, payInr, profitInr })
    everyone.set(who, p)
  }
  for (const u of out) for (const p of u.people) if (p.payInr !== 0 || p.profitInr !== 0) put(p.cqid, u.name, p.payInr, p.profitInr)
  for (const [e, v] of company) if (v !== 0) put(cqid(e), COMPANY, v, 0)

  return {
    month: input.month, noUnitTasks,
    units: out.filter(u => u.income.length || u.expenses.length || u.tasks.length || u.unfinished),
    everyone: [...everyone.values()].sort((a, b) => a.cqid.localeCompare(b.cqid)),
  }
}

/** What still keeps a unit's figures from being final, in plain words. Empty = final. */
export function openPoints(u: ClosingUnit): string[] {
  const out: string[] = []
  if (u.missing) {
    out.push(`${u.missing} of ${plural(u.tasks.length, 'task')} ${u.missing === 1 ? 'has' : 'have'} no contribution yet. Pay for ${u.missing === 1 ? 'it' : 'them'} is not counted, so the profit shows too high until it is added.`)
  }
  for (const n of u.checkInvoices) out.push(`Invoice ${n} has lines in two currencies, so its total may be wrong. Check it before using these figures.`)
  if (u.unfinished) out.push(`${plural(u.unfinished, 'task')} dated in this month ${u.unfinished === 1 ? 'is' : 'are'} not finished and not counted.`)
  return out
}

/** How the figures were worked out, for the page and the files. */
export function closingBasis(u: ClosingUnit): string[] {
  const spans = u.income.filter(i => i.otherTasks > 0)
  return [
    'Income is the full value of the work finished in the month, whether or not the client has paid. Work on an invoice counts as that invoice, in full.',
    ...spans.map(i => `${i.label}: ${i.invoices.join(', ')} also covers ${plural(i.otherTasks, 'task')} from other months. Pay for ${i.otherTasks === 1 ? 'it' : 'them'} belongs to ${i.otherTasks === 1 ? 'that month' : 'those months'} and is not counted here.`),
    ...(u.later ? [`${plural(u.later, 'task')} ${u.later === 1 ? 'is' : 'are'} on an invoice that goes on into a later month. That income counts there.`] : []),
    'Pay is for this month\'s work, as the app calculates it. Pay based on money collected is worked out as if all of it were collected.',
    'Salaries paid in this month for earlier months are not included.',
    ...(u.people.some(p => p.sharePct != null) ? ['Pay for work is taken out first. The profit that is left is shared by the agreement.'] : []),
  ]
}
