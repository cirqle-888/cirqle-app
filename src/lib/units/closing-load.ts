import 'server-only'
/* eslint-disable @typescript-eslint/no-explicit-any -- rows arrive untyped from PostgREST (see load.ts) */

/** Read what the Closing Report needs (lib/units/closing) for one month. Reads only. */

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll, fetchAllIn } from '@/lib/supabase/server'
import { computeAwardsForMonth } from '@/lib/ownership/engine'
import { isMonthFinalized } from '@/lib/payroll/compute'
import { isFinishedTaskStatus } from '@/lib/social/plan'
import { lastDayOfMonthISO, monthStartISO } from '@/lib/utils/local-date'
import { loadAllocation } from './allocate-load'
import { buildClosing, type ClosingAward, type ClosingReport, type ClosingTaskIn } from './closing'
import { loadInvoices } from './load'
import { buildUnitReport, REPORT_START, TEAM_PAY } from './report'

type Admin = SupabaseClient<any, any, any>

export interface LoadedClosing {
  /** "December 2026" */
  periodLabel: string
  /** Months that can be picked, newest first ("Dec 2026"). */
  months: { value: string; label: string }[]
  /** When the figures were read (ISO instant). */
  readAt: string
  report: ClosingReport
}

const num = (v: unknown) => Number(v ?? 0) || 0
const day = (v: unknown) => String(v ?? '').slice(0, 10)
const one = (v: any) => (Array.isArray(v) ? v[0] : v) ?? null
const label = (m: string, month: 'long' | 'short' = 'long') => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month, year: 'numeric', timeZone: 'UTC' })

async function rows(p: PromiseLike<{ data: any[] | null; error?: any }>, what: string): Promise<any[]> {
  const r = await p
  if (r.error) throw new Error(`Could not read ${what}: ${r.error.message ?? r.error}`)
  return r.data ?? []
}

/** The months the report covers so far, newest first. */
export function closingMonths(thisMonth = monthStartISO(0).slice(0, 7)): string[] {
  const out: string[] = []
  let [y, m] = (thisMonth > REPORT_START ? thisMonth : REPORT_START).split('-').map(Number)
  for (let k = `${y}-${String(m).padStart(2, '0')}`; k >= REPORT_START; k = `${y}-${String(m).padStart(2, '0')}`) {
    out.push(k)
    m -= 1
    if (!m) { m = 12; y -= 1 }
  }
  return out
}

/** Last month: the one being closed. */
export const defaultClosingMonth = (): string => {
  const last = monthStartISO(-1).slice(0, 7)
  return last < REPORT_START ? REPORT_START : last
}

/** The month's role awards: as paid once its payroll is closed, worked out now before that. */
async function loadAwards(admin: Admin, month: number, year: number): Promise<ClosingAward[]> {
  const shape = (a: { employeeId: string; basis: string; percent: number | null; rate: number | null; earned: number; breakdown: any }): ClosingAward => ({
    employeeId: a.employeeId, basis: a.basis, percent: a.percent, rateInr: a.rate, earnedInr: a.earned,
    label: a.breakdown?.ruleLabel || a.breakdown?.programName || 'Role pay',
    scopeKind: a.breakdown?.scopeKind ?? 'company', scopeId: a.breakdown?.scopeId ?? null,
    items: Array.isArray(a.breakdown?.items) ? a.breakdown.items : [],
  })
  if (await isMonthFinalized(admin, month, year)) {
    const stored = await rows(fetchAll(admin.from('ownership_awards')
      .select('id, employee_id, basis, percent, fixed_amount_inr, earned_inr, breakdown')
      .eq('booked_month', month).eq('booked_year', year).order('id')), 'role pay')
    if (stored.length) {
      return stored.map(a => shape({
        employeeId: a.employee_id, basis: a.basis, percent: a.percent == null ? null : num(a.percent),
        rate: a.fixed_amount_inr == null ? null : num(a.fixed_amount_inr), earned: num(a.earned_inr), breakdown: a.breakdown,
      }))
    }
  }
  return (await computeAwardsForMonth(admin, month, year)).map(a => shape({
    employeeId: a.employeeId, basis: a.basis, percent: a.percent, rate: a.fixedAmountInr, earned: a.earnedInr, breakdown: a.breakdown,
  }))
}

export async function loadClosing(admin: Admin, month: string): Promise<LoadedClosing> {
  const [year, mon] = month.split('-').map(Number)
  const from = `${month}-01`, to = lastDayOfMonthISO(year, mon)

  const [books, taskRows, services, clients, billed, awards, payroll] = await Promise.all([
    loadAllocation(admin, month, { toMonth: month, ignoreStart: false }),
    rows(fetchAll(admin.from('tasks')
      .select('id, task_number, title, task_date, client_id, service_id, status, billing_amount_inr, client:clients(name)')
      .is('deleted_at', null).gte('task_date', from).lte('task_date', to).order('id')), 'tasks'),
    rows(fetchAll(admin.from('services').select('id, category_id').order('id')), 'services'),
    rows(fetchAll(admin.from('clients').select('id, department_id').not('department_id', 'is', null).order('id')), 'client departments'),
    // Invoices for the month with no tasks on them (a retainer, a website).
    rows(fetchAll(admin.from('invoices').select('id')
      .or(`and(billing_period_end.gte.${from},billing_period_end.lte.${to}),and(billing_period_end.is.null,issue_date.gte.${from},issue_date.lte.${to})`).order('id')), 'invoices'),
    loadAwards(admin, mon, year),
    rows(fetchAll(admin.from('payroll').select('id, employee_id, base_salary, bonus').eq('month', mon).eq('year', year).order('id')), 'payroll'),
  ])
  const serviceCategory = new Map(services.map(s => [s.id as string, (s.category_id as string | null) ?? null]))

  const live = taskRows.filter(t => t.status !== 'cancelled')
  const ids = live.map(t => t.id as string)
  const [scores, items] = ids.length ? await Promise.all([
    rows(fetchAllIn((chunk: string[]) => admin.from('contribution_scores').select('task_id, employee_id, earnings_inr').in('task_id', chunk), ids), 'contributions'),
    rows(fetchAllIn((chunk: string[]) => admin.from('invoice_items').select('invoice_id, task_id').in('task_id', chunk), ids), 'invoice lines'),
  ]) : [[], []]
  const scoresOf = new Map<string, { employeeId: string; earnedInr: number }[]>()
  for (const s of scores) scoresOf.set(s.task_id, [...(scoresOf.get(s.task_id) ?? []), { employeeId: s.employee_id, earnedInr: num(s.earnings_inr) }])

  const withTasks = new Set(items.map(i => i.invoice_id as string))
  const read = await loadInvoices(admin, [...new Set([...withTasks, ...billed.map(i => i.id as string)])], serviceCategory, books.shares.assignments)
  const linesOf = new Map<string, typeof read.lines>()
  for (const l of read.lines) linesOf.set(l.invoiceId, [...(linesOf.get(l.invoiceId) ?? []), l])

  const tasks: ClosingTaskIn[] = live.map(t => ({
    id: t.id, number: t.task_number == null ? null : Number(t.task_number), title: t.title ?? null, date: day(t.task_date),
    clientId: t.client_id ?? null, clientName: one(t.client)?.name ?? null,
    categoryId: t.service_id ? serviceCategory.get(t.service_id) ?? null : null,
    valueInr: num(t.billing_amount_inr), finished: isFinishedTaskStatus(t.status), scores: scoresOf.get(t.id) ?? [],
  }))

  // Everything the Cash Book says a unit cost in the month, without anyone's pay.
  const spent = buildUnitReport([{
    ledgers: books.shares.result.ledgers, general: books.shares.result.general, rows: books.rows, noUnitRevenueInr: 0,
  }]).units
  const general = books.units.filter(u => u.sharesGeneralCosts).map(u => u.id)

  return {
    periodLabel: label(month),
    months: closingMonths().map(value => ({ value, label: label(value, 'short') })),
    readAt: new Date().toISOString(),
    report: buildClosing({
      month, units: books.shares.departments, tasks, awards, cqidOf: books.cqidOf,
      pinOfClient: new Map(clients.map(c => [c.id as string, c.department_id as string])),
      invoices: read.invoices
        .filter(i => i.status !== 'cancelled' && i.status !== 'void')
        .map(i => {
          const lines = linesOf.get(i.id) ?? []
          const dated = lines.filter(l => l.taskOn)
          const currency = read.currencyOf.get(i.id)
          return {
            id: i.id, number: i.number, clientId: i.clientId, clientName: i.clientName, ownInr: i.ownInr,
            override: i.override ? i.override.departmentId : undefined,
            lines: i.lines.map((l, n) => ({ ...l, taskId: lines[n]?.taskId ?? null })),
            lastTaskOn: dated.map(l => l.taskOn!).sort().at(-1) ?? null,
            otherTasks: dated.filter(l => l.taskOn! < from || l.taskOn! > to).length,
            mixedCurrency: !!currency && lines.some(l => l.total !== 0 && !!l.currency && l.currency !== currency),
          }
        })
        // Billed for this month, but its tasks are all from others: theirs to count.
        .filter(i => withTasks.has(i.id) || !i.lastTaskOn),
      costs: new Map(spent.map(u => [u.id, u.expenses.filter(e => e.label !== TEAM_PAY)])),
      otherIncome: new Map(spent.map(u => [u.id, u.clients.find(c => c.label === 'Other income')?.amountInr ?? 0])),
      fixedPay: payroll.map(p => ({
        employeeId: p.employee_id as string, amountInr: num(p.base_salary) + num(p.bonus),
        unitIds: books.unitsOfEmployee.get(p.employee_id)?.length ? books.unitsOfEmployee.get(p.employee_id)! : general,
      })).filter(p => p.amountInr !== 0),
    }),
  }
}
